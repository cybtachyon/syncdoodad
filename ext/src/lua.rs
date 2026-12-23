//! Lua SavedVariables surgeon — the Rust mirror of the `nshm:lua`
//! contract implemented by the TS reference in `src/lua/`.
//!
//! - [`parse_lua`] / [`serialize_lua`]: an iterative (explicit-stack)
//!   parser/serializer for the Lua 5.1 table-constructor subset used
//!   by SavedVariables files. Same grammar, same canonical output
//!   format, same error behaviour as the TS reference, so the two
//!   implementations agree on the shared golden fixtures in
//!   `test/fixtures/lua/` (loaded verbatim via `include_str!` in the
//!   tests below).
//! - [`extract_keys`] / [`patch_keys`]: the staging contract.
//!   `extract_keys` stages only the requested top-level variables
//!   into a [`StagingBlob`]; `patch_keys` deep-merges a blob into a
//!   target file, keeping local values for `ignore_key_paths` dot
//!   paths (`*` matches exactly one segment, e.g.
//!   `ElvDB.profiles.*.movers`).
//! - [`parse_config_wtf`] / [`serialize_config_wtf`]: the line-based
//!   `Config.wtf` representation.
//!
//! Nothing here executes Lua: only literals and table constructors
//! are accepted. `local`, function calls/definitions, operators,
//! `return`, and any other statement are parse errors with a line
//! number — never silent corruption.

use std::collections::HashSet;
use std::fmt;
use std::time::{SystemTime, UNIX_EPOCH};

/// Maximum size of a Lua / Config.wtf source accepted by the parsers
/// (64 MiB), mirroring `MAX_LUA_FILE_BYTES` in the TS reference.
pub const MAX_LUA_FILE_BYTES: usize = 64 * 1024 * 1024;

/// Format tag carried by every [`StagingBlob`].
pub const LUA_BLOB_FORMAT: &str = "syncdoodad/lua-blob@1";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/// A SavedVariables source could not be parsed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LuaParseError {
    pub message: String,
    /// 1-based line.
    pub line: usize,
    /// 1-based column, when known.
    pub column: Option<usize>,
}

impl LuaParseError {
    /// Stable machine-readable code, mirroring the TS error codes.
    pub fn code(&self) -> &'static str {
        "ERR_LUA_PARSE"
    }
}

impl fmt::Display for LuaParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.column {
            Some(column) => write!(
                f,
                "Lua parse error at line {}, column {}: {}",
                self.line, column, self.message
            ),
            None => write!(f, "Lua parse error at line {}: {}", self.line, self.message),
        }
    }
}

impl std::error::Error for LuaParseError {}

/// A source exceeded [`MAX_LUA_FILE_BYTES`] before parsing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LuaFileTooLargeError {
    pub byte_length: usize,
    pub limit: usize,
}

impl LuaFileTooLargeError {
    /// Stable machine-readable code, mirroring the TS error codes.
    pub fn code(&self) -> &'static str {
        "ERR_LUA_TOO_LARGE"
    }
}

impl fmt::Display for LuaFileTooLargeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "Lua source is {} bytes, exceeding the {} byte limit",
            self.byte_length, self.limit
        )
    }
}

impl std::error::Error for LuaFileTooLargeError {}

/// Errors raised by the Lua surgeon.
#[derive(Debug, Clone, PartialEq)]
pub enum LuaError {
    Parse(LuaParseError),
    TooLarge(LuaFileTooLargeError),
    InvalidArgument(String),
}

impl LuaError {
    /// Stable machine-readable code, mirroring the TS error codes.
    pub fn code(&self) -> &'static str {
        match self {
            LuaError::Parse(_) => "ERR_LUA_PARSE",
            LuaError::TooLarge(_) => "ERR_LUA_TOO_LARGE",
            LuaError::InvalidArgument(_) => "ERR_INVALID_ARGUMENT",
        }
    }

    fn parse_at(message: impl Into<String>, line: usize, column: Option<usize>) -> Self {
        LuaError::Parse(LuaParseError {
            message: message.into(),
            line,
            column,
        })
    }
}

impl fmt::Display for LuaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LuaError::Parse(error) => write!(f, "{error}"),
            LuaError::TooLarge(error) => write!(f, "{error}"),
            LuaError::InvalidArgument(message) => write!(f, "invalid argument: {message}"),
        }
    }
}

impl std::error::Error for LuaError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            LuaError::Parse(error) => Some(error),
            LuaError::TooLarge(error) => Some(error),
            LuaError::InvalidArgument(_) => None,
        }
    }
}

impl From<LuaParseError> for LuaError {
    fn from(error: LuaParseError) -> Self {
        LuaError::Parse(error)
    }
}

impl From<LuaFileTooLargeError> for LuaError {
    fn from(error: LuaFileTooLargeError) -> Self {
        LuaError::TooLarge(error)
    }
}

fn invalid_argument(message: impl Into<String>) -> LuaError {
    LuaError::InvalidArgument(message.into())
}

/// Reject sources over [`MAX_LUA_FILE_BYTES`] (measured in UTF-8
/// bytes) before any tokenizing happens.
pub fn assert_within_budget(source: &str) -> Result<(), LuaError> {
    if source.len() > MAX_LUA_FILE_BYTES {
        return Err(LuaError::TooLarge(LuaFileTooLargeError {
            byte_length: source.len(),
            limit: MAX_LUA_FILE_BYTES,
        }));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Value model
// ---------------------------------------------------------------------------

/// A table key: a string (named field) or a number (array index).
#[derive(Debug, Clone, PartialEq)]
pub enum LuaKey {
    Str(String),
    Num(f64),
}

impl LuaKey {
    fn normalize(&self) -> LuaKey {
        match self {
            // -0 is indistinguishable from 0 in Lua.
            LuaKey::Num(0.0) => LuaKey::Num(0.0),
            other => other.clone(),
        }
    }
}

/// An ordered Lua table. `entries` is in first-insertion order;
/// re-assigning an existing key updates its value in place without
/// moving it. A `nil` value is never stored: like WoW, an entry
/// whose value is `nil` is omitted entirely.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct LuaTable {
    pub entries: Vec<(LuaKey, LuaValue)>,
}

/// A Lua value as found in a SavedVariables file.
#[derive(Debug, Clone, PartialEq)]
pub enum LuaValue {
    Nil,
    Bool(bool),
    Number(f64),
    String(String),
    Table(LuaTable),
}

/// One top-level global assignment, e.g. `ElvDB = { ... }`.
#[derive(Debug, Clone, PartialEq)]
pub struct LuaAssignment {
    pub name: String,
    pub value: LuaValue,
}

/// A parsed SavedVariables file: its top-level assignments, in order.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct LuaFile {
    pub variables: Vec<LuaAssignment>,
}

pub fn is_table(value: &LuaValue) -> bool {
    matches!(value, LuaValue::Table(_))
}

pub fn make_table(entries: Vec<(LuaKey, LuaValue)>) -> LuaTable {
    LuaTable { entries }
}

/// Look up `key` in `table`; `None` when absent.
pub fn table_get<'a>(table: &'a LuaTable, key: &LuaKey) -> Option<&'a LuaValue> {
    table
        .entries
        .iter()
        .find(|(entry_key, _)| entry_key == key)
        .map(|(_, value)| value)
}

/// Assign `key` to `value`, preserving first-insertion order.
/// Assigning `nil` removes the entry; assigning an existing key
/// updates its value in place.
pub fn table_set(table: &mut LuaTable, key: LuaKey, value: LuaValue) {
    let key = key.normalize();
    if let Some(index) = table
        .entries
        .iter()
        .position(|(entry_key, _)| *entry_key == key)
    {
        if matches!(value, LuaValue::Nil) {
            table.entries.remove(index);
        } else {
            table.entries[index].1 = value;
        }
        return;
    }
    if !matches!(value, LuaValue::Nil) {
        table.entries.push((key, value));
    }
}

/// Deep-copy a Lua value. Iterative (explicit stack), so deeply
/// nested tables do not exhaust the call stack.
pub fn clone_value(value: &LuaValue) -> LuaValue {
    let LuaValue::Table(root) = value else {
        return value.clone();
    };
    // Each frame builds its own copy locally; a finished child frame
    // is inserted into its parent under the pending key, which
    // preserves entry order without mutating a half-built tree.
    struct Frame<'a> {
        source: &'a LuaTable,
        built: LuaTable,
        index: usize,
        pending_key: Option<LuaKey>,
    }
    let mut stack: Vec<Frame<'_>> = vec![Frame {
        source: root,
        built: LuaTable::default(),
        index: 0,
        pending_key: None,
    }];
    while let Some(frame) = stack.last_mut() {
        if frame.index >= frame.source.entries.len() {
            let finished = stack.pop().unwrap();
            let Some(parent) = stack.last_mut() else {
                return LuaValue::Table(finished.built);
            };
            parent.built.entries.push((
                finished.pending_key.unwrap(),
                LuaValue::Table(finished.built),
            ));
            continue;
        }
        let index = frame.index;
        frame.index += 1;
        // Rebind `source` as a local Copy reference so the entry
        // borrow does not alias the mutable frame borrow.
        let source: &'_ LuaTable = frame.source;
        let (key, child) = &source.entries[index];
        if let LuaValue::Table(child_table) = child {
            // The child frame carries the key under which it will be
            // inserted into its parent when it finishes.
            stack.push(Frame {
                source: child_table,
                built: LuaTable::default(),
                index: 0,
                pending_key: Some(key.clone()),
            });
        } else {
            frame.built.entries.push((key.clone(), child.clone()));
        }
    }
    unreachable!("the root frame always returns from the loop")
}

/// Structural equality of two Lua values, including table key order.
/// Iterative (explicit stack).
pub fn value_equals(a: &LuaValue, b: &LuaValue) -> bool {
    let mut stack: Vec<(&LuaValue, &LuaValue)> = vec![(a, b)];
    while let Some((left, right)) = stack.pop() {
        match (left, right) {
            (LuaValue::Table(left), LuaValue::Table(right)) => {
                if left.entries.len() != right.entries.len() {
                    return false;
                }
                for (i, (left_key, left_value)) in left.entries.iter().enumerate() {
                    let (right_key, right_value) = &right.entries[i];
                    if left_key != right_key {
                        return false;
                    }
                    stack.push((left_value, right_value));
                }
            }
            _ => {
                if left != right {
                    return false;
                }
            }
        }
    }
    true
}

/// Structural equality of two parsed files, including assignment
/// order.
pub fn file_equals(a: &LuaFile, b: &LuaFile) -> bool {
    if a.variables.len() != b.variables.len() {
        return false;
    }
    a.variables
        .iter()
        .zip(b.variables.iter())
        .all(|(left, right)| left.name == right.name && value_equals(&left.value, &right.value))
}

// ---------------------------------------------------------------------------
// Lexer
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TokenKind {
    Name,
    Str,
    Number,
    Punct,
    Eof,
}

#[derive(Debug, Clone, PartialEq)]
enum TokenValue {
    Name(String),
    Str(String),
    Number(f64),
    Punct(char),
}

#[derive(Debug, Clone)]
struct Token {
    kind: TokenKind,
    value: TokenValue,
    line: usize,
    column: usize,
}

const RESERVED_WORDS: &[&str] = &[
    "and", "break", "do", "else", "elseif", "end", "false", "for", "function", "goto", "if", "in",
    "local", "nil", "not", "or", "repeat", "return", "then", "true", "until", "while",
];

pub fn is_reserved_word(name: &str) -> bool {
    RESERVED_WORDS.contains(&name)
}

fn is_digit(c: Option<char>) -> bool {
    c.is_some_and(|c| c.is_ascii_digit())
}

fn is_hex_digit(c: Option<char>) -> bool {
    c.is_some_and(|c| c.is_ascii_hexdigit())
}

fn is_name_start(c: Option<char>) -> bool {
    c.is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
}

fn is_name_char(c: Option<char>) -> bool {
    c.is_some_and(|c| c.is_ascii_alphabetic() || c.is_ascii_digit() || c == '_')
}

/// Tokenize `source`. Throws (returns) [`LuaError::Parse`] on
/// lexical errors.
fn lex(source: &str) -> Result<Vec<Token>, LuaError> {
    let chars: Vec<char> = source.chars().collect();
    let mut tokens: Vec<Token> = Vec::new();
    let mut i = 0usize;
    let mut line = 1usize;
    let mut column = 1usize;
    macro_rules! peek {
        ($offset:expr) => {
            chars.get(i + $offset).copied()
        };
    }
    macro_rules! advance {
        () => {{
            let c = chars[i];
            i += 1;
            if c == '\n' {
                line += 1;
                column = 1;
            } else {
                column += 1;
            }
            c
        }};
    }
    macro_rules! fail {
        ($msg:expr) => {
            return Err(LuaError::parse_at($msg, line, Some(column)))
        };
        ($msg:expr, $at_line:expr, $at_col:expr) => {
            return Err(LuaError::parse_at($msg, $at_line, Some($at_col)))
        };
    }

    while i < chars.len() {
        let char = peek!(0).unwrap();
        if matches!(char, ' ' | '\t' | '\r' | '\n' | '\x0b' | '\x0c') {
            advance!();
            continue;
        }
        // Comments: `--` line comment or `--[[ ]]` block comment.
        if char == '-' && peek!(1) == Some('-') {
            if peek!(2) == Some('[') && peek!(3) == Some('[') {
                let (start_line, start_col) = (line, column);
                advance!();
                advance!();
                advance!();
                advance!();
                let mut closed = false;
                while i < chars.len() {
                    if peek!(0) == Some(']') && peek!(1) == Some(']') {
                        advance!();
                        advance!();
                        closed = true;
                        break;
                    }
                    advance!();
                }
                if !closed {
                    fail!("unterminated block comment", start_line, start_col);
                }
                continue;
            }
            while i < chars.len() && peek!(0) != Some('\n') {
                advance!();
            }
            continue;
        }

        let start_line = line;
        let start_col = column;

        // Long strings: [[ ... ]] (first newline after [[ is skipped).
        if char == '[' && peek!(1) == Some('[') {
            advance!();
            advance!();
            if peek!(0) == Some('\r') {
                advance!();
                if peek!(0) == Some('\n') {
                    advance!();
                }
            } else if peek!(0) == Some('\n') {
                advance!();
            }
            let mut value = String::new();
            let mut closed = false;
            while i < chars.len() {
                if peek!(0) == Some(']') && peek!(1) == Some(']') {
                    advance!();
                    advance!();
                    closed = true;
                    break;
                }
                value.push(advance!());
            }
            if !closed {
                fail!("unterminated long string", start_line, start_col);
            }
            tokens.push(Token {
                kind: TokenKind::Str,
                value: TokenValue::Str(value),
                line: start_line,
                column: start_col,
            });
            continue;
        }

        // Quoted strings with Lua 5.1 escapes.
        if char == '"' || char == '\'' {
            let quote = advance!();
            let mut value = String::new();
            let mut closed = false;
            while i < chars.len() {
                let current = peek!(0).unwrap();
                if current == quote {
                    advance!();
                    closed = true;
                    break;
                }
                if current == '\n' || current == '\r' {
                    fail!("unterminated string literal", start_line, start_col);
                }
                if current == '\\' {
                    advance!();
                    let Some(escape) = peek!(0) else {
                        fail!("unterminated string literal", start_line, start_col);
                    };
                    if escape == '\n' || escape == '\r' {
                        // Backslash-newline: line continuation.
                        advance!();
                        if escape == '\r' && peek!(0) == Some('\n') {
                            advance!();
                        }
                        continue;
                    }
                    let simple: Option<char> = match escape {
                        'a' => Some('\u{7}'),
                        'b' => Some('\u{8}'),
                        'f' => Some('\u{c}'),
                        'n' => Some('\n'),
                        'r' => Some('\r'),
                        't' => Some('\t'),
                        'v' => Some('\u{b}'),
                        '\\' => Some('\\'),
                        '"' => Some('"'),
                        '\'' => Some('\''),
                        _ => None,
                    };
                    if let Some(simple) = simple {
                        value.push(simple);
                        advance!();
                        continue;
                    }
                    if is_digit(Some(escape)) {
                        let mut digits = String::new();
                        while digits.len() < 3 && is_digit(peek!(0)) {
                            digits.push(advance!());
                        }
                        let code: u32 = digits.parse().map_err(|_| {
                            LuaError::parse_at(
                                "decimal escape out of range",
                                start_line,
                                Some(start_col),
                            )
                        })?;
                        if code > 255 {
                            fail!(format!("decimal escape \\{digits} is out of range (0-255)"));
                        }
                        value.push(char::from_u32(code).unwrap());
                        continue;
                    }
                    fail!(format!("invalid escape sequence \\{escape}"));
                }
                value.push(advance!());
            }
            if !closed {
                fail!("unterminated string literal", start_line, start_col);
            }
            tokens.push(Token {
                kind: TokenKind::Str,
                value: TokenValue::Str(value),
                line: start_line,
                column: start_col,
            });
            continue;
        }

        // Numbers: hex integers, decimal integers/floats, exponents.
        if is_digit(Some(char)) || (char == '.' && is_digit(peek!(1))) {
            if char == '0' && matches!(peek!(1), Some('x') | Some('X')) {
                advance!();
                advance!();
                let mut digits = String::new();
                while is_hex_digit(peek!(0)) {
                    digits.push(advance!());
                }
                if digits.is_empty() {
                    fail!("malformed hexadecimal number", start_line, start_col);
                }
                let mut value = 0.0f64;
                for digit in digits.chars() {
                    value = value * 16.0 + digit.to_digit(16).unwrap() as f64;
                }
                if !value.is_finite() {
                    fail!("number is out of range", start_line, start_col);
                }
                tokens.push(Token {
                    kind: TokenKind::Number,
                    value: TokenValue::Number(value),
                    line: start_line,
                    column: start_col,
                });
                continue;
            }
            let mut text = String::new();
            while is_digit(peek!(0)) {
                text.push(advance!());
            }
            if peek!(0) == Some('.') && peek!(1) != Some('.') {
                text.push(advance!());
                while is_digit(peek!(0)) {
                    text.push(advance!());
                }
            }
            if matches!(peek!(0), Some('e') | Some('E')) {
                let mut exponent_sign = peek!(1);
                if matches!(exponent_sign, Some('+') | Some('-')) {
                    exponent_sign = peek!(2);
                }
                if is_digit(exponent_sign) {
                    text.push(advance!()); // e/E
                    if matches!(peek!(0), Some('+') | Some('-')) {
                        text.push(advance!());
                    }
                    while is_digit(peek!(0)) {
                        text.push(advance!());
                    }
                }
            }
            let value: f64 = text.parse().map_err(|_| {
                LuaError::parse_at(
                    format!("number '{text}' is out of range"),
                    start_line,
                    Some(start_col),
                )
            })?;
            if !value.is_finite() {
                fail!(
                    format!("number '{text}' is out of range"),
                    start_line,
                    start_col
                );
            }
            tokens.push(Token {
                kind: TokenKind::Number,
                value: TokenValue::Number(value),
                line: start_line,
                column: start_col,
            });
            continue;
        }

        if is_name_start(Some(char)) {
            let mut text = String::new();
            while is_name_char(peek!(0)) {
                text.push(advance!());
            }
            tokens.push(Token {
                kind: TokenKind::Name,
                value: TokenValue::Name(text.clone()),
                line: start_line,
                column: start_col,
            });
            continue;
        }

        // Single-character punctuation.
        let punct = advance!();
        tokens.push(Token {
            kind: TokenKind::Punct,
            value: TokenValue::Punct(punct),
            line: start_line,
            column: start_col,
        });
    }
    tokens.push(Token {
        kind: TokenKind::Eof,
        value: TokenValue::Punct('\0'),
        line,
        column,
    });
    Ok(tokens)
}

// ---------------------------------------------------------------------------
// Parser (iterative state machine, mirrors src/lua/parser.ts)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FrameState {
    Field,
    Value,
    Separator,
    Key,
    KeyClose,
    KeyEquals,
}

struct TableFrame {
    table: LuaTable,
    state: FrameState,
    next_positional: usize,
    pending_key: Option<LuaKey>,
    pending_sign: Option<i32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Expecting {
    Name,
    Equals,
    Value,
}

struct Parser {
    tokens: Vec<Token>,
    position: usize,
    file: LuaFile,
    stack: Vec<TableFrame>,
    expecting: Expecting,
    pending_name: Option<String>,
}

fn describe(token: &Token) -> String {
    match &token.value {
        TokenValue::Str(value) => format!("string {value:?}"),
        TokenValue::Number(value) => format!("number {value}"),
        TokenValue::Name(name) => format!("'{name}'"),
        TokenValue::Punct('\0') => "end of file".to_string(),
        TokenValue::Punct(punct) => format!("'{punct}'"),
    }
}

fn is_punct(token: &Token, value: char) -> bool {
    matches!(&token.value, TokenValue::Punct(p) if *p == value)
}

fn add_entry(table: &mut LuaTable, key: LuaKey, value: LuaValue) {
    if matches!(value, LuaValue::Nil) {
        return;
    }
    let key = key.normalize();
    for (entry_key, entry_value) in table.entries.iter_mut() {
        if *entry_key == key {
            *entry_value = value;
            return;
        }
    }
    table.entries.push((key, value));
}

fn add_assignment(file: &mut LuaFile, name: String, value: LuaValue) {
    for assignment in file.variables.iter_mut() {
        if assignment.name == name {
            assignment.value = value;
            return;
        }
    }
    file.variables.push(LuaAssignment { name, value });
}

impl Parser {
    fn current(&self) -> Token {
        self.tokens[self.position].clone()
    }

    fn lookahead(&self) -> Token {
        let index = (self.position + 1).min(self.tokens.len() - 1);
        self.tokens[index].clone()
    }

    fn take(&mut self) -> Token {
        let token = self.tokens[self.position].clone();
        self.position += 1;
        token
    }

    fn fail(&self, token: &Token, message: impl Into<String>) -> LuaError {
        LuaError::parse_at(message, token.line, Some(token.column))
    }

    /// Attach a just-finished value to its parent (table frame or
    /// top level).
    fn complete_value(&mut self, value: LuaValue) -> Result<(), LuaError> {
        let Some(frame) = self.stack.last_mut() else {
            let Some(name) = self.pending_name.take() else {
                return Err(self.fail(
                    &self.current(),
                    "internal error: value without a pending assignment",
                ));
            };
            add_assignment(&mut self.file, name, value);
            self.expecting = Expecting::Name;
            return Ok(());
        };
        if frame.state == FrameState::Value {
            let Some(key) = frame.pending_key.take() else {
                return Err(self.fail(
                    &self.current(),
                    "internal error: keyed field without a pending key",
                ));
            };
            add_entry(&mut frame.table, key, value);
            frame.state = FrameState::Separator;
            return Ok(());
        }
        // Positional field: the index advances even when the value
        // is nil.
        let index = frame.next_positional;
        frame.next_positional += 1;
        add_entry(&mut frame.table, LuaKey::Num(index as f64), value);
        frame.state = FrameState::Separator;
        Ok(())
    }

    /// Begin a value at `token`. Returns true when the token was
    /// consumed as the start of a value.
    fn start_value(&mut self, token: &Token) -> Result<bool, LuaError> {
        if is_punct(token, '{') {
            self.take();
            self.stack.push(TableFrame {
                table: LuaTable::default(),
                state: FrameState::Field,
                next_positional: 1,
                pending_key: None,
                pending_sign: None,
            });
            return Ok(true);
        }
        if token.kind == TokenKind::Str {
            let TokenValue::Str(value) = self.take().value else {
                unreachable!()
            };
            self.complete_value(LuaValue::String(value))?;
            return Ok(true);
        }
        if token.kind == TokenKind::Number {
            let TokenValue::Number(value) = self.take().value else {
                unreachable!()
            };
            self.complete_value(LuaValue::Number(value))?;
            return Ok(true);
        }
        if token.kind == TokenKind::Name {
            let TokenValue::Name(word) = &token.value else {
                unreachable!()
            };
            let word = word.clone();
            match word.as_str() {
                "true" | "false" | "nil" => {
                    self.take();
                    let value = match word.as_str() {
                        "true" => LuaValue::Bool(true),
                        "false" => LuaValue::Bool(false),
                        _ => LuaValue::Nil,
                    };
                    self.complete_value(value)?;
                    return Ok(true);
                }
                "local" => {
                    return Err(self.fail(
                        token,
                        "`local` declarations are not allowed in SavedVariables; use a global assignment",
                    ));
                }
                "function" => {
                    return Err(self.fail(
                        token,
                        "function definitions are not allowed in SavedVariables",
                    ));
                }
                _ => {
                    if is_reserved_word(&word) {
                        return Err(self.fail(
                            token,
                            format!("expected a value, found reserved word '{word}'"),
                        ));
                    }
                    if is_punct(&self.lookahead(), '(') {
                        return Err(self.fail(
                            token,
                            format!("function call '{word}(...)' is not allowed in SavedVariables"),
                        ));
                    }
                    return Err(self.fail(token, format!("expected a value, found '{word}'")));
                }
            }
        }
        if is_punct(token, '-') || is_punct(token, '+') {
            let sign = if is_punct(token, '-') { -1.0 } else { 1.0 };
            if self.stack.is_empty() {
                // Top-level signed number: only a number may follow.
                let next = self.lookahead();
                let TokenValue::Number(number) = next.value else {
                    return Err(self.fail(
                        token,
                        format!(
                            "expected a number after '{}'",
                            if is_punct(token, '-') { '-' } else { '+' }
                        ),
                    ));
                };
                self.take();
                self.take();
                self.complete_value(LuaValue::Number(sign * number))?;
                return Ok(true);
            }
            let frame = self.stack.last_mut().unwrap();
            if matches!(frame.state, FrameState::Field | FrameState::Value) {
                frame.pending_sign = Some(if sign < 0.0 { -1 } else { 1 });
                self.take();
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Value start where a signed number is resolved via the
    /// frame's pending sign.
    fn finish_signed_value(&mut self, token: &Token) -> Result<bool, LuaError> {
        let Some(frame) = self.stack.last_mut() else {
            return Ok(false);
        };
        let Some(sign) = frame.pending_sign else {
            return Ok(false);
        };
        let TokenValue::Number(number) = token.value else {
            return Err(self.fail(
                token,
                format!("expected a number after sign, found {}", describe(token)),
            ));
        };
        frame.pending_sign = None;
        self.take();
        self.complete_value(LuaValue::Number(sign as f64 * number))?;
        Ok(true)
    }

    fn run(mut self) -> Result<LuaFile, LuaError> {
        loop {
            let token = self.current();
            if token.kind == TokenKind::Eof {
                if !self.stack.is_empty() {
                    return Err(self.fail(&token, "unterminated table constructor (missing `}`)"));
                }
                if self.expecting != Expecting::Name {
                    return Err(self.fail(
                        &token,
                        "unexpected end of file in the middle of an assignment",
                    ));
                }
                return Ok(self.file);
            }

            if self.stack.is_empty() {
                // ---- Top level ----
                match self.expecting {
                    Expecting::Name => {
                        if is_punct(&token, ';') {
                            self.take();
                            continue;
                        }
                        if token.kind != TokenKind::Name {
                            return Err(self.fail(
                                &token,
                                format!("expected a variable name, found {}", describe(&token)),
                            ));
                        }
                        let TokenValue::Name(name) = token.value.clone() else {
                            unreachable!()
                        };
                        if name == "local" {
                            return Err(self.fail(
                                &token,
                                "`local` declarations are not allowed in SavedVariables; use a global assignment",
                            ));
                        }
                        if name == "function" {
                            return Err(self.fail(
                                &token,
                                "function definitions are not allowed in SavedVariables",
                            ));
                        }
                        if is_reserved_word(&name) {
                            return Err(self.fail(
                                &token,
                                format!("reserved word '{name}' cannot be used as a variable name"),
                            ));
                        }
                        if is_punct(&self.lookahead(), '(') {
                            return Err(self.fail(
                                &token,
                                format!(
                                    "function call '{name}(...)' is not allowed in SavedVariables"
                                ),
                            ));
                        }
                        self.pending_name = Some(name);
                        self.expecting = Expecting::Equals;
                        self.take();
                        continue;
                    }
                    Expecting::Equals => {
                        if !is_punct(&token, '=') {
                            return Err(self.fail(
                                &token,
                                format!(
                                    "expected '=' after '{}', found {}",
                                    self.pending_name.as_deref().unwrap_or("?"),
                                    describe(&token)
                                ),
                            ));
                        }
                        self.expecting = Expecting::Value;
                        self.take();
                        continue;
                    }
                    Expecting::Value => {
                        if !self.start_value(&token)? {
                            return Err(self.fail(
                                &token,
                                format!("expected a value, found {}", describe(&token)),
                            ));
                        }
                        continue;
                    }
                }
            }

            // ---- Inside a table constructor ----
            let state = self.stack.last().unwrap().state;
            match state {
                FrameState::Separator => {
                    if is_punct(&token, ',') || is_punct(&token, ';') {
                        self.stack.last_mut().unwrap().state = FrameState::Field;
                        self.take();
                        continue;
                    }
                    if is_punct(&token, '}') {
                        self.take();
                        let finished = self.stack.pop().unwrap();
                        self.complete_value(LuaValue::Table(finished.table))?;
                        continue;
                    }
                    return Err(self.fail(
                        &token,
                        format!(
                            "expected ',' or '}}' in table constructor, found {}",
                            describe(&token)
                        ),
                    ));
                }
                FrameState::Field => {
                    if is_punct(&token, '}') {
                        self.take();
                        let finished = self.stack.pop().unwrap();
                        self.complete_value(LuaValue::Table(finished.table))?;
                        continue;
                    }
                    if self.stack.last().unwrap().pending_sign.is_some() {
                        if !self.finish_signed_value(&token)? {
                            return Err(self.fail(
                                &token,
                                format!("expected a number after sign, found {}", describe(&token)),
                            ));
                        }
                        continue;
                    }
                    if is_punct(&token, '[') {
                        self.stack.last_mut().unwrap().state = FrameState::Key;
                        self.take();
                        continue;
                    }
                    if token.kind == TokenKind::Name {
                        let TokenValue::Name(name) = token.value.clone() else {
                            unreachable!()
                        };
                        if !is_reserved_word(&name) {
                            if is_punct(&self.lookahead(), '=') {
                                let frame = self.stack.last_mut().unwrap();
                                frame.pending_key = Some(LuaKey::Str(name));
                                frame.state = FrameState::Value;
                                self.take(); // key name
                                self.take(); // `=`
                                continue;
                            }
                            if is_punct(&self.lookahead(), '(') {
                                return Err(self.fail(
                                    &token,
                                    format!("function call '{name}(...)' is not allowed in SavedVariables"),
                                ));
                            }
                            return Err(self.fail(
                                &token,
                                format!("expected '=' after key '{name}' in table constructor"),
                            ));
                        }
                    }
                    if self.start_value(&token)? {
                        continue;
                    }
                    return Err(self.fail(
                        &token,
                        format!("expected a table field or '}}', found {}", describe(&token)),
                    ));
                }
                FrameState::Value => {
                    if self.stack.last().unwrap().pending_sign.is_some() {
                        if !self.finish_signed_value(&token)? {
                            return Err(self.fail(
                                &token,
                                format!("expected a number after sign, found {}", describe(&token)),
                            ));
                        }
                        continue;
                    }
                    if !self.start_value(&token)? {
                        return Err(self.fail(
                            &token,
                            format!(
                                "expected a value for key {:?}, found {}",
                                self.stack.last().unwrap().pending_key,
                                describe(&token)
                            ),
                        ));
                    }
                    continue;
                }
                FrameState::Key => {
                    if token.kind == TokenKind::Str {
                        let TokenValue::Str(value) = self.take().value else {
                            unreachable!()
                        };
                        let frame = self.stack.last_mut().unwrap();
                        frame.pending_key = Some(LuaKey::Str(value));
                        frame.state = FrameState::KeyClose;
                        continue;
                    }
                    if token.kind == TokenKind::Number {
                        let TokenValue::Number(value) = self.take().value else {
                            unreachable!()
                        };
                        let frame = self.stack.last_mut().unwrap();
                        frame.pending_key = Some(LuaKey::Num(value));
                        frame.state = FrameState::KeyClose;
                        continue;
                    }
                    if is_punct(&token, '-') || is_punct(&token, '+') {
                        let next = self.lookahead();
                        let TokenValue::Number(number) = next.value else {
                            return Err(self.fail(
                                &token,
                                format!(
                                    "expected a number after '{}' in table key",
                                    if is_punct(&token, '-') { '-' } else { '+' }
                                ),
                            ));
                        };
                        let key = if is_punct(&token, '-') {
                            -number
                        } else {
                            number
                        };
                        self.take();
                        self.take();
                        let frame = self.stack.last_mut().unwrap();
                        frame.pending_key = Some(LuaKey::Num(key));
                        frame.state = FrameState::KeyClose;
                        continue;
                    }
                    return Err(self.fail(
                        &token,
                        format!(
                            "expected a string or number key in '[...]', found {}",
                            describe(&token)
                        ),
                    ));
                }
                FrameState::KeyClose => {
                    if !is_punct(&token, ']') {
                        return Err(self.fail(
                            &token,
                            format!("expected ']' after table key, found {}", describe(&token)),
                        ));
                    }
                    self.stack.last_mut().unwrap().state = FrameState::KeyEquals;
                    self.take();
                    continue;
                }
                FrameState::KeyEquals => {
                    if !is_punct(&token, '=') {
                        return Err(self.fail(
                            &token,
                            format!("expected '=' after table key, found {}", describe(&token)),
                        ));
                    }
                    self.stack.last_mut().unwrap().state = FrameState::Value;
                    self.take();
                }
            }
        }
    }
}

/// Parse a SavedVariables source into an ordered [`LuaFile`].
pub fn parse_lua(source: &str) -> Result<LuaFile, LuaError> {
    assert_within_budget(source)?;
    let tokens = lex(source)?;
    Parser {
        tokens,
        position: 0,
        file: LuaFile::default(),
        stack: Vec::new(),
        expecting: Expecting::Name,
        pending_name: None,
    }
    .run()
}

// ---------------------------------------------------------------------------
// Serializer (iterative, canonical format; mirrors src/lua/serializer.ts)
// ---------------------------------------------------------------------------

/// Format a number in JS `String(n)` style: plain decimal for
/// `1e-6 <= |n| < 1e21`, exponent form (`1e+21`, `1e-7`) outside
/// that range, integers without a decimal point.
pub fn format_number_js(value: f64) -> Result<String, LuaError> {
    if !value.is_finite() {
        return Err(invalid_argument(format!(
            "cannot serialize non-finite Lua number: {value}"
        )));
    }
    if value == 0.0 {
        return Ok("0".to_string());
    }
    if value.abs() >= 1e21 || value.abs() < 1e-6 {
        let rendered = format!("{value:e}");
        let (mantissa, exponent) = rendered.split_once('e').unwrap();
        let exponent: i32 = exponent.parse().unwrap();
        let sign = if exponent >= 0 { "+" } else { "" };
        return Ok(format!("{mantissa}e{sign}{exponent}"));
    }
    Ok(format!("{value}"))
}

fn format_string_js(value: &str) -> String {
    let mut out = String::from("\"");
    for char in value.chars() {
        match char {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            '\r' => out.push_str("\\r"),
            other if (other as u32) < 0x20 || (other as u32) == 0x7f => {
                out.push_str(&format!("\\{:03}", other as u32));
            }
            other => out.push(other),
        }
    }
    out.push('"');
    out
}

fn format_scalar_js(value: &LuaValue) -> Result<String, LuaError> {
    match value {
        LuaValue::String(value) => Ok(format_string_js(value)),
        LuaValue::Number(value) => format_number_js(*value),
        LuaValue::Bool(true) => Ok("true".to_string()),
        LuaValue::Bool(false) => Ok("false".to_string()),
        LuaValue::Nil => Ok("nil".to_string()),
        LuaValue::Table(_) => Err(invalid_argument("expected a scalar value")),
    }
}

fn has_visible_entries(table: &LuaTable) -> bool {
    table
        .entries
        .iter()
        .any(|(_, value)| !matches!(value, LuaValue::Nil))
}

fn is_identifier_key(key: &str) -> bool {
    let mut chars = key.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

struct SerializeFrame<'a> {
    table: &'a LuaTable,
    /// Indent level of the closing `}` (entries sit one deeper).
    indent: usize,
    index: usize,
    /// Next array index that may be written bare (positional).
    next_positional: f64,
}

fn key_prefix(key: &LuaKey, frame: &mut SerializeFrame<'_>) -> Result<String, LuaError> {
    match key {
        LuaKey::Num(number) => {
            if *number == frame.next_positional {
                frame.next_positional += 1.0;
                return Ok(String::new());
            }
            if number.fract() == 0.0 && *number >= frame.next_positional {
                frame.next_positional = number + 1.0;
            }
            Ok(format!("[{}] = ", format_number_js(*number)?))
        }
        LuaKey::Str(name) => {
            if is_identifier_key(name) && !is_reserved_word(name) {
                Ok(format!("{name} = "))
            } else {
                Ok(format!("[{}] = ", format_string_js(name)))
            }
        }
    }
}

/// Serialize a parsed file back to canonical SavedVariables text.
/// One assignment per line block, two-space indent, trailing comma
/// on every entry, exactly one trailing newline (empty input ->
/// empty output).
pub fn serialize_lua(file: &LuaFile) -> Result<String, LuaError> {
    let mut lines: Vec<String> = Vec::new();
    for assignment in &file.variables {
        let LuaValue::Table(value) = &assignment.value else {
            lines.push(format!(
                "{} = {}",
                assignment.name,
                format_scalar_js(&assignment.value)?
            ));
            continue;
        };
        if !has_visible_entries(value) {
            lines.push(format!("{} = {{}}", assignment.name));
            continue;
        }
        lines.push(format!("{} = {{", assignment.name));
        let mut stack: Vec<SerializeFrame<'_>> = vec![SerializeFrame {
            table: value,
            indent: 0,
            index: 0,
            next_positional: 1.0,
        }];
        while let Some(frame) = stack.last_mut() {
            if frame.index >= frame.table.entries.len() {
                let finished = stack.pop().unwrap();
                lines.push(format!(
                    "{}{}",
                    "  ".repeat(finished.indent),
                    if stack.is_empty() { "}" } else { "}," }
                ));
                continue;
            }
            // Rebind `table` as a Copy reference so entry borrows
            // outlive the mutable frame borrow (needed for push).
            let table: &'_ LuaTable = frame.table;
            let (key, entry_value) = &table.entries[frame.index];
            frame.index += 1;
            if matches!(entry_value, LuaValue::Nil) {
                continue;
            }
            let prefix = format!(
                "{}{}",
                "  ".repeat(frame.indent + 1),
                key_prefix(key, frame)?
            );
            if let LuaValue::Table(entry_table) = entry_value {
                let child_indent = frame.indent + 1;
                if !has_visible_entries(entry_table) {
                    lines.push(format!("{prefix}{}", "{{}},"));
                } else {
                    lines.push(format!("{prefix}{{"));
                    stack.push(SerializeFrame {
                        table: entry_table,
                        indent: child_indent,
                        index: 0,
                        next_positional: 1.0,
                    });
                }
            } else {
                lines.push(format!("{prefix}{},", format_scalar_js(entry_value)?));
            }
        }
    }
    if lines.is_empty() {
        Ok(String::new())
    } else {
        Ok(format!("{}\n", lines.join("\n")))
    }
}

// ---------------------------------------------------------------------------
// Staging blob: extract_keys / patch_keys
// ---------------------------------------------------------------------------

/// A staged extraction: only the requested top-level variables that
/// were present in the source, plus the names that were absent.
/// `variables` preserves request order.
#[derive(Debug, Clone, PartialEq)]
pub struct StagingBlob {
    pub format: String,
    /// ISO-8601 UTC timestamp of the extraction.
    pub exported_at: String,
    /// Originating machine; `SYNC_DOODAD_MACHINE_ID` wins verbatim.
    pub machine_id: String,
    pub variables: Vec<(String, LuaValue)>,
    /// Requested variable names that were not present in the source.
    pub missing: Vec<String>,
}

impl StagingBlob {
    pub fn get(&self, name: &str) -> Option<&LuaValue> {
        self.variables
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value)
    }
}

#[derive(Debug, Clone, Default)]
pub struct ExtractOptions {
    /// ISO-8601 timestamp stamped into the blob; defaults to now.
    pub exported_at: Option<String>,
    /// Machine id stamped into the blob; defaults to the local
    /// machine context, where `SYNC_DOODAD_MACHINE_ID` wins verbatim.
    pub machine_id: Option<String>,
}

fn now_iso8601() -> String {
    let Ok(duration) = SystemTime::now().duration_since(UNIX_EPOCH) else {
        return "1970-01-01T00:00:00.000Z".to_string();
    };
    let total_seconds = duration.as_secs();
    let millis = duration.subsec_millis();
    let days = (total_seconds / 86_400) as i64;
    let seconds_of_day = total_seconds % 86_400;
    // Civil-from-days (Howard Hinnant's algorithm), proleptic
    // Gregorian calendar.
    let shifted = days + 719_468;
    let era = if shifted >= 0 {
        shifted
    } else {
        shifted - 146_096
    } / 146_097;
    let day_of_era = shifted - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let mut year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = if month_prime < 10 {
        month_prime + 3
    } else {
        month_prime - 9
    };
    if month <= 2 {
        year += 1;
    }
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        seconds_of_day / 3600,
        (seconds_of_day % 3600) / 60,
        seconds_of_day % 60
    )
}

/// Extract only `top_level_vars` from `source` into a staging blob.
/// Absent variables are reported in `missing` (request order,
/// de-duplicated) rather than raising; a duplicate request is staged
/// once.
pub fn extract_keys(
    source: &str,
    top_level_vars: &[&str],
    options: ExtractOptions,
) -> Result<StagingBlob, LuaError> {
    let file = parse_lua(source)?;
    let mut variables: Vec<(String, LuaValue)> = Vec::new();
    let mut missing: Vec<String> = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();
    for name in top_level_vars {
        if !seen.insert(*name) {
            continue;
        }
        match file
            .variables
            .iter()
            .find(|assignment| assignment.name == *name)
        {
            Some(assignment) => variables.push((name.to_string(), assignment.value.clone())),
            None => missing.push(name.to_string()),
        }
    }
    Ok(StagingBlob {
        format: LUA_BLOB_FORMAT.to_string(),
        exported_at: options.exported_at.unwrap_or_else(now_iso8601),
        machine_id: options
            .machine_id
            .unwrap_or_else(crate::machine::machine_id_from_env),
        variables,
        missing,
    })
}

struct IgnorePattern {
    segments: Vec<String>,
}

fn parse_ignore_patterns(ignore_key_paths: &[&str]) -> Result<Vec<IgnorePattern>, LuaError> {
    let mut patterns = Vec::new();
    for raw in ignore_key_paths {
        if raw.is_empty() {
            return Err(invalid_argument(format!(
                "ignore key path must be a non-empty string, got {raw:?}"
            )));
        }
        let segments: Vec<String> = raw.split('.').map(str::to_string).collect();
        if segments.iter().any(|segment| segment.is_empty()) {
            return Err(invalid_argument(format!(
                "ignore key path '{raw}' has an empty segment"
            )));
        }
        patterns.push(IgnorePattern { segments });
    }
    Ok(patterns)
}

/// Whole-path match: same length, each segment equal or `*`
/// (matching exactly one segment).
fn matches_ignore(patterns: &[IgnorePattern], path: &[String]) -> bool {
    patterns.iter().any(|pattern| {
        pattern.segments.len() == path.len()
            && pattern
                .segments
                .iter()
                .zip(path.iter())
                .all(|(segment, actual)| segment == "*" || segment == actual)
    })
}

fn key_to_segment(key: &LuaKey) -> String {
    match key {
        LuaKey::Num(number) => format_number_js(*number).unwrap_or_else(|_| format!("{number}")),
        LuaKey::Str(name) => name.clone(),
    }
}

fn lookup_incoming<'a>(table: &'a LuaTable, key: &LuaKey) -> Option<&'a LuaValue> {
    table_get(table, key)
}

fn has_key(table: &LuaTable, key: &LuaKey) -> bool {
    table.entries.iter().any(|(entry_key, _)| entry_key == key)
}

/// Deep-merge `incoming` into a fresh copy of `target`. Ignored
/// paths keep the target subtree and (when both sides had the key)
/// are recorded in `preserved`. Inputs are never mutated.
fn merge_tables(
    target: &LuaTable,
    incoming: &LuaTable,
    path: &[String],
    patterns: &[IgnorePattern],
    preserved: &mut Vec<String>,
    seen_preserved: &mut HashSet<String>,
) -> LuaTable {
    let mut result = LuaTable::default();
    for (key, target_value) in &target.entries {
        let mut child_path = path.to_vec();
        child_path.push(key_to_segment(key));
        let Some(incoming_value) = lookup_incoming(incoming, key) else {
            result
                .entries
                .push((key.clone(), clone_value(target_value)));
            continue;
        };
        if matches_ignore(patterns, &child_path) {
            let concrete = child_path.join(".");
            if seen_preserved.insert(concrete.clone()) {
                preserved.push(concrete);
            }
            result
                .entries
                .push((key.clone(), clone_value(target_value)));
            continue;
        }
        if let (LuaValue::Table(target_table), LuaValue::Table(incoming_table)) =
            (target_value, incoming_value)
        {
            result.entries.push((
                key.clone(),
                LuaValue::Table(merge_tables(
                    target_table,
                    incoming_table,
                    &child_path,
                    patterns,
                    preserved,
                    seen_preserved,
                )),
            ));
        } else if matches!(incoming_value, LuaValue::Nil) {
            result
                .entries
                .push((key.clone(), clone_value(target_value)));
        } else {
            result
                .entries
                .push((key.clone(), clone_value(incoming_value)));
        }
    }
    for (key, incoming_value) in &incoming.entries {
        if has_key(target, key) || matches!(incoming_value, LuaValue::Nil) {
            continue;
        }
        let mut child_path = path.to_vec();
        child_path.push(key_to_segment(key));
        if matches_ignore(patterns, &child_path) {
            continue; // never import an ignored path
        }
        result
            .entries
            .push((key.clone(), clone_value(incoming_value)));
    }
    result
}

#[derive(Debug, Clone, PartialEq)]
pub struct PatchResult {
    /// Serialized merged source, or the original source when
    /// unchanged.
    pub source: String,
    /// Whether the merge actually changed the target's structure.
    pub changed: bool,
    /// Concrete dot-paths where an ignore pattern matched, both
    /// sides had a value, and the local (target) value was kept.
    pub preserved_paths: Vec<String>,
}

/// Merge `blob` variables into the target source. Tables merge
/// recursively; ignore patterns keep local values for whole
/// subtrees and never import blob-only values at ignored paths.
/// When the merge changes nothing, the original `target_source` is
/// returned verbatim with `changed: false`.
pub fn patch_keys(
    target_source: &str,
    blob: &StagingBlob,
    ignore_key_paths: &[&str],
) -> Result<PatchResult, LuaError> {
    if blob.format != LUA_BLOB_FORMAT {
        return Err(invalid_argument(format!(
            "patchKeys requires a blob with format {LUA_BLOB_FORMAT:?}"
        )));
    }
    let patterns = parse_ignore_patterns(ignore_key_paths)?;
    let target = parse_lua(target_source)?;

    let mut merged = LuaFile::default();
    let mut preserved: Vec<String> = Vec::new();
    let mut seen_preserved: HashSet<String> = HashSet::new();

    for assignment in &target.variables {
        let Some(incoming_value) = blob.get(&assignment.name) else {
            merged.variables.push(LuaAssignment {
                name: assignment.name.clone(),
                value: clone_value(&assignment.value),
            });
            continue;
        };
        if matches_ignore(&patterns, std::slice::from_ref(&assignment.name)) {
            if seen_preserved.insert(assignment.name.clone()) {
                preserved.push(assignment.name.clone());
            }
            merged.variables.push(LuaAssignment {
                name: assignment.name.clone(),
                value: clone_value(&assignment.value),
            });
            continue;
        }
        if let (LuaValue::Table(target_table), LuaValue::Table(incoming_table)) =
            (&assignment.value, incoming_value)
        {
            merged.variables.push(LuaAssignment {
                name: assignment.name.clone(),
                value: LuaValue::Table(merge_tables(
                    target_table,
                    incoming_table,
                    std::slice::from_ref(&assignment.name),
                    &patterns,
                    &mut preserved,
                    &mut seen_preserved,
                )),
            });
        } else if matches!(incoming_value, LuaValue::Nil) {
            merged.variables.push(LuaAssignment {
                name: assignment.name.clone(),
                value: clone_value(&assignment.value),
            });
        } else {
            merged.variables.push(LuaAssignment {
                name: assignment.name.clone(),
                value: clone_value(incoming_value),
            });
        }
    }

    for (name, incoming_value) in &blob.variables {
        if target
            .variables
            .iter()
            .any(|assignment| assignment.name == *name)
            || matches!(incoming_value, LuaValue::Nil)
        {
            continue;
        }
        if matches_ignore(&patterns, std::slice::from_ref(name)) {
            continue; // never import an ignored top-level variable
        }
        merged.variables.push(LuaAssignment {
            name: name.clone(),
            value: clone_value(incoming_value),
        });
    }

    if file_equals(&target, &merged) {
        Ok(PatchResult {
            source: target_source.to_string(),
            changed: false,
            preserved_paths: preserved,
        })
    } else {
        Ok(PatchResult {
            source: serialize_lua(&merged)?,
            changed: true,
            preserved_paths: preserved,
        })
    }
}

// ---------------------------------------------------------------------------
// Config.wtf (line-based; mirrors src/lua/config.ts)
// ---------------------------------------------------------------------------

/// A scalar value in a `Config.wtf` `SET key value` line.
#[derive(Debug, Clone, PartialEq)]
pub enum ConfigValue {
    Str(String),
    Num(f64),
    Bool(bool),
}

/// One line of a parsed `Config.wtf`.
#[derive(Debug, Clone, PartialEq)]
pub enum ConfigLine {
    Set {
        key: String,
        value: ConfigValue,
        /// Whether the value was double-quoted in the source line.
        quoted: bool,
        /// The value token exactly as written in the source.
        raw_value: String,
    },
    /// Verbatim line: comment, blank line, or non-`SET` content.
    Raw { text: String },
}

/// A parsed `Config.wtf`, preserving every line and its order.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ConfigWtfFile {
    pub lines: Vec<ConfigLine>,
}

fn split_config_lines(source: &str) -> Vec<String> {
    if source.is_empty() {
        return Vec::new();
    }
    let mut lines = Vec::new();
    let mut current = String::new();
    let mut chars = source.chars().peekable();
    while let Some(char) = chars.next() {
        match char {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                lines.push(std::mem::take(&mut current));
            }
            '\n' => lines.push(std::mem::take(&mut current)),
            other => current.push(other),
        }
    }
    if !current.is_empty() {
        lines.push(current);
    }
    lines
}

fn parse_set_line(text: &str) -> Option<(String, String)> {
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() && chars[i].is_whitespace() {
        i += 1;
    }
    if chars[i..].starts_with(&['S', 'E', 'T']) {
        i += 3;
    } else {
        return None;
    }
    if i >= chars.len() || !chars[i].is_whitespace() {
        return None;
    }
    while i < chars.len() && chars[i].is_whitespace() {
        i += 1;
    }
    let key_start = i;
    while i < chars.len() && !chars[i].is_whitespace() {
        i += 1;
    }
    if i == key_start || i >= chars.len() || !chars[i].is_whitespace() {
        return None;
    }
    let key: String = chars[key_start..i].iter().collect();
    while i < chars.len() && chars[i].is_whitespace() {
        i += 1;
    }
    let raw_value: String = chars[i..].iter().collect::<String>().trim_end().to_string();
    if raw_value.is_empty() {
        return None;
    }
    Some((key, raw_value))
}

fn is_config_number_token(raw: &str) -> bool {
    let chars: Vec<char> = raw.chars().collect();
    let mut i = 0;
    if i < chars.len() && chars[i] == '-' {
        i += 1;
    }
    let int_start = i;
    while i < chars.len() && chars[i].is_ascii_digit() {
        i += 1;
    }
    if i == int_start {
        return false;
    }
    if i < chars.len() && chars[i] == '.' {
        i += 1;
        let frac_start = i;
        while i < chars.len() && chars[i].is_ascii_digit() {
            i += 1;
        }
        if i == frac_start {
            return false;
        }
    }
    if i < chars.len() && (chars[i] == 'e' || chars[i] == 'E') {
        i += 1;
        if i < chars.len() && (chars[i] == '+' || chars[i] == '-') {
            i += 1;
        }
        let exp_start = i;
        while i < chars.len() && chars[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_start {
            return false;
        }
    }
    i == chars.len()
}

fn unquote_config(raw: &str) -> String {
    raw[1..raw.len() - 1]
        .replace("\\\"", "\"")
        .replace("\\\\", "\\")
}

fn parse_config_value(raw: &str) -> (ConfigValue, bool) {
    if raw.len() >= 2 && raw.starts_with('"') && raw.ends_with('"') {
        return (ConfigValue::Str(unquote_config(raw)), true);
    }
    if is_config_number_token(raw) {
        if let Ok(value) = raw.parse::<f64>() {
            return (ConfigValue::Num(value), false);
        }
    }
    match raw {
        "true" => (ConfigValue::Bool(true), false),
        "false" => (ConfigValue::Bool(false), false),
        _ => (ConfigValue::Str(raw.to_string()), false),
    }
}

fn config_needs_quoting(value: &str) -> bool {
    value.is_empty()
        || value
            .chars()
            .any(|c| c.is_whitespace() || c == '"' || c == '\\')
        || is_config_number_token(value)
        || value == "true"
        || value == "false"
}

fn format_config_number(value: f64) -> String {
    if !value.is_finite() {
        if value.is_nan() {
            return "NaN".to_string();
        }
        return if value > 0.0 {
            "Infinity".to_string()
        } else {
            "-Infinity".to_string()
        };
    }
    format_number_js(value).unwrap()
}

fn format_config_value(value: &ConfigValue, quoted: bool) -> String {
    match value {
        ConfigValue::Str(text) if quoted || config_needs_quoting(text) => {
            format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
        }
        ConfigValue::Str(text) => text.clone(),
        ConfigValue::Num(value) => format_config_number(*value),
        ConfigValue::Bool(true) => "true".to_string(),
        ConfigValue::Bool(false) => "false".to_string(),
    }
}

/// Parse `Config.wtf` text, preserving comments, blanks, and order.
pub fn parse_config_wtf(source: &str) -> Result<ConfigWtfFile, LuaError> {
    assert_within_budget(source)?;
    let lines = split_config_lines(source)
        .into_iter()
        .map(|text| match parse_set_line(&text) {
            Some((key, raw_value)) => {
                let (value, quoted) = parse_config_value(&raw_value);
                ConfigLine::Set {
                    key,
                    value,
                    quoted,
                    raw_value,
                }
            }
            None => ConfigLine::Raw { text },
        })
        .collect();
    Ok(ConfigWtfFile { lines })
}

/// Serialize back to `Config.wtf` text (trailing newline when
/// non-empty). Parse → serialize reproduces the input byte-for-byte
/// except that line endings normalize to LF.
pub fn serialize_config_wtf(file: &ConfigWtfFile) -> String {
    if file.lines.is_empty() {
        return String::new();
    }
    let rendered: Vec<String> = file
        .lines
        .iter()
        .map(|line| match line {
            ConfigLine::Set { key, raw_value, .. } => format!("SET {key} {raw_value}"),
            ConfigLine::Raw { text } => text.clone(),
        })
        .collect();
    format!("{}\n", rendered.join("\n"))
}

/// Effective value of `key` (the last `SET` wins, as WoW applies
/// lines in order), or `None` when the key is absent.
pub fn get_config_value<'a>(file: &'a ConfigWtfFile, key: &str) -> Option<&'a ConfigValue> {
    let mut found = None;
    for line in &file.lines {
        if let ConfigLine::Set {
            key: line_key,
            value,
            ..
        } = line
        {
            if line_key == key {
                found = Some(value);
            }
        }
    }
    found
}

/// Set `key` to `value`, updating every existing `SET` line for the
/// key (so no stale duplicate survives) or appending a new line at
/// the end when the key is absent. Mutates `file`.
pub fn set_config_value(file: &mut ConfigWtfFile, key: &str, value: ConfigValue) {
    let mut found = false;
    for line in &mut file.lines {
        if let ConfigLine::Set {
            key: line_key,
            value: line_value,
            quoted,
            raw_value,
        } = line
        {
            if line_key == key {
                if let ConfigValue::Str(text) = &value {
                    *quoted = *quoted || config_needs_quoting(text);
                } else {
                    *quoted = false;
                }
                *line_value = value.clone();
                *raw_value = format_config_value(&value, *quoted);
                found = true;
            }
        }
    }
    if !found {
        let quoted = match &value {
            ConfigValue::Str(text) => config_needs_quoting(text),
            _ => false,
        };
        file.lines.push(ConfigLine::Set {
            key: key.to_string(),
            value: value.clone(),
            quoted,
            raw_value: format_config_value(&value, quoted),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    trait UnwrapTable {
        fn unwrap_table(self) -> LuaTable;
    }

    impl UnwrapTable for LuaValue {
        fn unwrap_table(self) -> LuaTable {
            match self {
                LuaValue::Table(table) => table,
                other => panic!("expected a table, got {other:?}"),
            }
        }
    }

    const AUCTIONATOR: &str = include_str!("../../test/fixtures/lua/auctionator.lua");
    const ELVUI: &str = include_str!("../../test/fixtures/lua/elvui.lua");
    const CONFIG_WTF: &str = include_str!("../../test/fixtures/lua/Config.wtf");

    fn fixed_options() -> ExtractOptions {
        ExtractOptions {
            exported_at: Some("2026-12-22T00:00:00.000Z".to_string()),
            machine_id: Some("test-machine-1".to_string()),
        }
    }

    fn blob_from(source: &str, vars: &[&str]) -> StagingBlob {
        extract_keys(source, vars, fixed_options()).unwrap()
    }

    fn first_value(source: &str) -> LuaValue {
        let file = parse_lua(source).unwrap();
        assert_eq!(file.variables.len(), 1);
        file.variables.into_iter().next().unwrap().value
    }

    fn get<'a>(table: &'a LuaTable, key: &LuaKey) -> Option<&'a LuaValue> {
        table_get(table, key)
    }

    fn get_in<'a>(mut current: &'a LuaValue, keys: &[LuaKey]) -> Option<&'a LuaValue> {
        for key in keys {
            let LuaValue::Table(table) = current else {
                return None;
            };
            current = table_get(table, key)?;
        }
        Some(current)
    }

    fn assert_round_trips(source: &str) {
        let parsed = parse_lua(source).unwrap();
        let reserialized = serialize_lua(&parsed).unwrap();
        let reparsed = parse_lua(&reserialized).unwrap();
        assert!(
            file_equals(&parsed, &reparsed),
            "parse -> serialize -> parse must be deep-equal"
        );
        assert_eq!(
            serialize_lua(&reparsed).unwrap(),
            reserialized,
            "serialization must be idempotent"
        );
    }

    #[test]
    fn round_trips_golden_fixtures() {
        assert_round_trips(AUCTIONATOR);
        assert_round_trips(ELVUI);
    }

    #[test]
    fn preserves_insertion_order_and_structure_from_elvui() {
        let file = parse_lua(ELVUI).unwrap();
        assert_eq!(file.variables[0].name, "ElvDB");
        let LuaValue::Table(root) = &file.variables[0].value else {
            panic!("ElvDB must be a table")
        };
        assert_eq!(
            root.entries
                .iter()
                .map(|(k, _)| k.clone())
                .collect::<Vec<_>>(),
            [
                LuaKey::Str("version".into()),
                LuaKey::Str("global".into()),
                LuaKey::Str("profiles".into()),
                LuaKey::Str("namespaces".into()),
            ]
        );
        let LuaValue::Table(profiles) = get(root, &LuaKey::Str("profiles".into())).unwrap() else {
            panic!("profiles must be a table")
        };
        assert_eq!(
            profiles
                .entries
                .iter()
                .map(|(k, _)| k.clone())
                .collect::<Vec<_>>(),
            [
                LuaKey::Str("Default".into()),
                LuaKey::Str("Alternate".into())
            ]
        );
        let LuaValue::Table(default_profile) =
            get(profiles, &LuaKey::Str("Default".into())).unwrap()
        else {
            panic!("Default must be a table")
        };
        let LuaValue::Table(movers) = get(default_profile, &LuaKey::Str("movers".into())).unwrap()
        else {
            panic!("movers must be a table")
        };
        let LuaValue::Table(minimap) = get(movers, &LuaKey::Str("Minimap".into())).unwrap() else {
            panic!("Minimap must be a table")
        };
        assert_eq!(
            get(minimap, &LuaKey::Str("x".into())),
            Some(&LuaValue::Number(12.0))
        );
        assert_eq!(
            get(minimap, &LuaKey::Str("y".into())),
            Some(&LuaValue::Number(-40.0))
        );
    }

    #[test]
    fn drops_nil_entries_from_auctionator_fixture() {
        let file = parse_lua(AUCTIONATOR).unwrap();
        let LuaValue::Table(ref root) = file
            .variables
            .iter()
            .find(|assignment| assignment.name == "AuctionatorDB")
            .unwrap()
            .value
        else {
            panic!("AuctionatorDB must be a table")
        };
        let LuaValue::Table(config) = get(root, &LuaKey::Str("config".into())).unwrap() else {
            panic!("config must be a table")
        };
        assert_eq!(get(config, &LuaKey::Str("staleEntry".into())), None);
    }

    #[test]
    fn parses_numbers() {
        let LuaValue::Table(value) = first_value("X = { 42, 1.5, 1e3, -12.25, 0x1F, .5, 5. }")
        else {
            panic!("expected a table")
        };
        assert_eq!(
            value
                .entries
                .iter()
                .map(|(_, v)| v.clone())
                .collect::<Vec<_>>(),
            [
                LuaValue::Number(42.0),
                LuaValue::Number(1.5),
                LuaValue::Number(1000.0),
                LuaValue::Number(-12.25),
                LuaValue::Number(31.0),
                LuaValue::Number(0.5),
                LuaValue::Number(5.0),
            ]
        );
    }

    #[test]
    fn decodes_string_escapes() {
        assert_eq!(
            first_value(r#"X = "a\nb\tc\\d\"e\'f\065g""#),
            LuaValue::String("a\nb\tc\\d\"e'fAg".to_string())
        );
    }

    #[test]
    fn parses_single_quoted_and_long_strings() {
        assert_eq!(
            first_value(r"X = 'it\'s'"),
            LuaValue::String("it's".to_string())
        );
        assert_eq!(
            first_value("X = [[line1\nline2]]"),
            LuaValue::String("line1\nline2".to_string())
        );
    }

    #[test]
    fn skips_comments() {
        let LuaValue::Table(value) =
            first_value("-- lead\nX = { --[[ block\ncomment ]] 1, -- tail\n2 } -- end")
        else {
            panic!("expected a table")
        };
        assert_eq!(
            value
                .entries
                .iter()
                .map(|(_, v)| v.clone())
                .collect::<Vec<_>>(),
            [LuaValue::Number(1.0), LuaValue::Number(2.0)]
        );
    }

    #[test]
    fn supports_key_forms_and_trailing_separators() {
        let LuaValue::Table(value) =
            first_value(r#"X = { plain = 1; ["spaced key"] = 2, [10] = 3, "pos", }"#)
        else {
            panic!("expected a table")
        };
        assert_eq!(
            value.entries,
            [
                (LuaKey::Str("plain".into()), LuaValue::Number(1.0)),
                (LuaKey::Str("spaced key".into()), LuaValue::Number(2.0)),
                (LuaKey::Num(10.0), LuaValue::Number(3.0)),
                (LuaKey::Num(1.0), LuaValue::String("pos".into())),
            ]
        );
    }

    #[test]
    fn duplicate_keys_keep_first_position_last_value() {
        let LuaValue::Table(value) = first_value("X = { a = 1, b = 2, a = 3 }") else {
            panic!("expected a table")
        };
        assert_eq!(
            value.entries,
            [
                (LuaKey::Str("a".into()), LuaValue::Number(3.0)),
                (LuaKey::Str("b".into()), LuaValue::Number(2.0)),
            ]
        );
    }

    #[test]
    fn positional_indices_advance_past_nil() {
        let LuaValue::Table(value) = first_value("X = { 1, nil, 3 }") else {
            panic!("expected a table")
        };
        assert_eq!(
            value.entries,
            [
                (LuaKey::Num(1.0), LuaValue::Number(1.0)),
                (LuaKey::Num(3.0), LuaValue::Number(3.0)),
            ]
        );
    }

    #[test]
    fn parses_multiple_assignments_and_top_level_nil() {
        let file = parse_lua("A = 1\nB = nil\nC = \"x\"\n").unwrap();
        assert_eq!(
            file.variables
                .iter()
                .map(|assignment| (assignment.name.clone(), assignment.value.clone()))
                .collect::<Vec<_>>(),
            [
                ("A".to_string(), LuaValue::Number(1.0)),
                ("B".to_string(), LuaValue::Nil),
                ("C".to_string(), LuaValue::String("x".into())),
            ]
        );
    }

    #[test]
    fn parses_empty_tables_and_reserved_word_keys() {
        let LuaValue::Table(value) = first_value(r#"X = { empty = {}, ["and"] = true }"#) else {
            panic!("expected a table")
        };
        assert_eq!(
            get(&value, &LuaKey::Str("empty".into())),
            Some(&LuaValue::Table(LuaTable::default()))
        );
        assert_eq!(
            get(&value, &LuaKey::Str("and".into())),
            Some(&LuaValue::Bool(true))
        );
    }

    #[test]
    fn parses_empty_file() {
        assert!(parse_lua("  -- only a comment\n")
            .unwrap()
            .variables
            .is_empty());
        assert_eq!(serialize_lua(&LuaFile::default()).unwrap(), "");
    }

    #[test]
    fn parse_errors_carry_line_numbers() {
        let cases: [(&str, &str, usize); 14] = [
            ("unterminated table", "X = {\n  a = 1,\n", 3),
            ("missing equals", "X 1", 1),
            ("local declaration", "local X = 1", 1),
            ("function call at top level", "Foo(1)", 1),
            ("function definition", "function Foo() end", 1),
            ("function call in table", "X = { Foo() }", 1),
            ("operator expression", "X = 1 + 2", 1),
            ("return statement", "return {}", 1),
            ("unterminated string", "X = \"abc", 1),
            ("invalid escape", r#"X = "a\qb""#, 1),
            ("malformed hex", "X = 0x", 1),
            ("non-literal key", "X = { [foo] = 1 }", 1),
            ("missing closing brace", "X = { a = 1", 1),
            ("value expected", "X = { a = }", 1),
        ];
        for (label, source, line) in cases {
            match parse_lua(source) {
                Err(LuaError::Parse(error)) => {
                    assert_eq!(error.line, line, "{label}");
                    assert_eq!(error.code(), "ERR_LUA_PARSE");
                    assert!(
                        error.to_string().contains(&format!("line {line}")),
                        "{label}"
                    );
                }
                other => panic!("{label}: expected parse error, got {other:?}"),
            }
        }
    }

    #[test]
    fn rejects_over_budget_and_accepts_exact_budget() {
        let too_big = format!("--{}", " ".repeat(MAX_LUA_FILE_BYTES));
        match parse_lua(&too_big) {
            Err(LuaError::TooLarge(error)) => {
                assert_eq!(error.limit, MAX_LUA_FILE_BYTES);
                assert_eq!(error.code(), "ERR_LUA_TOO_LARGE");
            }
            other => panic!("expected too-large error, got {other:?}"),
        }
        assert!(parse_lua(&" ".repeat(MAX_LUA_FILE_BYTES))
            .unwrap()
            .variables
            .is_empty());
    }

    #[test]
    fn parses_tables_nested_3000_deep() {
        let depth = 3000;
        let source = format!("X = {}1{}", "{".repeat(depth), "}".repeat(depth));
        let root = first_value(&source);
        let mut current = &root;
        let mut walked = 0;
        while let LuaValue::Table(table) = current {
            walked += 1;
            current = &table.entries[0].1;
        }
        assert_eq!(walked, depth);
        assert_eq!(current, &LuaValue::Number(1.0));
        assert_round_trips(&source);
    }

    #[test]
    fn serialize_writes_hex_as_decimal_and_escapes_controls() {
        let out = serialize_lua(&parse_lua(r#"X = { 0x1F, "a\001b" }"#).unwrap()).unwrap();
        assert!(out.contains("31,"), "{out}");
        assert!(out.contains(r#""a\001b""#), "{out}");
    }

    #[test]
    fn serialize_writes_numeric_keys_explicitly_after_gap() {
        let out = serialize_lua(&parse_lua("X = { 1, nil, 3 }").unwrap()).unwrap();
        assert!(out.contains("[3] = 3,"), "{out}");
    }

    #[test]
    fn serialize_ends_with_exactly_one_newline() {
        assert_eq!(
            serialize_lua(&parse_lua("X = 1").unwrap()).unwrap(),
            "X = 1\n"
        );
    }

    #[test]
    fn serialize_rejects_non_finite_numbers() {
        let file = LuaFile {
            variables: vec![LuaAssignment {
                name: "X".into(),
                value: LuaValue::Number(f64::INFINITY),
            }],
        };
        assert!(serialize_lua(&file).is_err());
    }

    #[test]
    fn table_set_and_clone_preserve_order() {
        let mut table = make_table(Vec::new());
        table_set(&mut table, LuaKey::Str("b".into()), LuaValue::Number(1.0));
        table_set(&mut table, LuaKey::Str("a".into()), LuaValue::Number(2.0));
        table_set(&mut table, LuaKey::Str("b".into()), LuaValue::Number(3.0));
        assert_eq!(
            table.entries,
            [
                (LuaKey::Str("b".into()), LuaValue::Number(3.0)),
                (LuaKey::Str("a".into()), LuaValue::Number(2.0)),
            ]
        );
        table_set(&mut table, LuaKey::Str("a".into()), LuaValue::Nil);
        assert_eq!(
            table.entries,
            [(LuaKey::Str("b".into()), LuaValue::Number(3.0))]
        );
        let original = make_table(vec![(
            LuaKey::Str("nested".into()),
            LuaValue::Table(make_table(vec![(
                LuaKey::Str("x".into()),
                LuaValue::Number(1.0),
            )])),
        )]);
        let mut cloned = clone_value(&LuaValue::Table(original)).unwrap_table();
        let entry = cloned
            .entries
            .iter_mut()
            .find(|(key, _)| *key == LuaKey::Str("nested".into()))
            .unwrap();
        let LuaValue::Table(nested) = &mut entry.1 else {
            panic!("nested must be a table")
        };
        table_set(nested, LuaKey::Str("x".into()), LuaValue::Number(99.0));
        assert!(!value_equals(
            &LuaValue::Table(cloned),
            &LuaValue::Table(make_table(vec![(
                LuaKey::Str("nested".into()),
                LuaValue::Table(make_table(vec![(
                    LuaKey::Str("x".into()),
                    LuaValue::Number(1.0)
                )]))
            )]))
        ));
    }

    #[test]
    fn clone_value_deep_copies_3000_deep() {
        let source = format!("X = {}1{}", "{".repeat(3000), "}".repeat(3000));
        let file = parse_lua(&source).unwrap();
        let cloned = clone_value(&file.variables[0].value);
        assert!(value_equals(&file.variables[0].value, &cloned));
        assert!(file_equals(
            &file,
            &LuaFile {
                variables: vec![LuaAssignment {
                    name: "X".into(),
                    value: cloned
                }]
            }
        ));
    }

    // ---- extract_keys ----

    #[test]
    fn extract_stages_only_requested_present_vars() {
        let blob = blob_from(
            AUCTIONATOR,
            &["AuctionatorDB", "MissingVar", "AuctionatorOptions"],
        );
        assert_eq!(blob.format, LUA_BLOB_FORMAT);
        assert_eq!(blob.exported_at, "2026-12-22T00:00:00.000Z");
        assert_eq!(blob.machine_id, "test-machine-1");
        assert_eq!(
            blob.variables
                .iter()
                .map(|(name, _)| name.as_str())
                .collect::<Vec<_>>(),
            ["AuctionatorDB", "AuctionatorOptions"]
        );
        assert_eq!(blob.missing, ["MissingVar"]);
    }

    #[test]
    fn extract_reports_missing_and_dedups_requests() {
        let blob = blob_from("A = 1\n", &["Nope", "Nope", "AlsoNope"]);
        assert_eq!(blob.missing, ["Nope", "AlsoNope"]);
        assert!(blob.variables.is_empty());
    }

    #[test]
    fn extract_defaults_are_well_formed() {
        let blob = extract_keys("A = 1\n", &["A"], ExtractOptions::default()).unwrap();
        // ISO-8601 UTC with milliseconds, from now_iso8601().
        assert_eq!(blob.exported_at.len(), 24);
        assert!(blob.exported_at.ends_with('Z'));
        assert!(!blob.machine_id.is_empty());
    }

    // ---- patch_keys ----

    #[test]
    fn patch_deep_merges_tables() {
        let target = r#"A = { keep = 1, shared = "local", nested = { x = 1, y = 2 } }"#;
        let incoming = blob_from(
            r#"A = { shared = "incoming", added = 3, nested = { y = 20, z = 30 } }"#,
            &["A"],
        );
        let result = patch_keys(target, &incoming, &[]).unwrap();
        assert!(result.changed);
        assert!(result.preserved_paths.is_empty());
        let file = parse_lua(&result.source).unwrap();
        let LuaValue::Table(merged) = &file.variables[0].value else {
            panic!("expected a table")
        };
        assert_eq!(
            get(merged, &LuaKey::Str("keep".into())),
            Some(&LuaValue::Number(1.0))
        );
        assert_eq!(
            get(merged, &LuaKey::Str("shared".into())),
            Some(&LuaValue::String("incoming".into()))
        );
        assert_eq!(
            get(merged, &LuaKey::Str("added".into())),
            Some(&LuaValue::Number(3.0))
        );
        assert_eq!(
            get_in(
                &LuaValue::Table(merged.clone()),
                &[LuaKey::Str("nested".into()), LuaKey::Str("x".into())]
            ),
            Some(&LuaValue::Number(1.0))
        );
        assert_eq!(
            get_in(
                &LuaValue::Table(merged.clone()),
                &[LuaKey::Str("nested".into()), LuaKey::Str("y".into())]
            ),
            Some(&LuaValue::Number(20.0))
        );
        assert_eq!(
            get_in(
                &LuaValue::Table(merged.clone()),
                &[LuaKey::Str("nested".into()), LuaKey::Str("z".into())]
            ),
            Some(&LuaValue::Number(30.0))
        );
    }

    #[test]
    fn patch_appends_blob_only_vars_and_replaces_on_type_change() {
        let incoming = blob_from(
            r#"A = "now a string"
B = { fresh = true }"#,
            &["A", "B"],
        );
        let merged = parse_lua(
            &patch_keys("A = { x = 1 }\n", &incoming, &[])
                .unwrap()
                .source,
        )
        .unwrap();
        assert_eq!(
            merged.variables[0].value,
            LuaValue::String("now a string".into())
        );
        assert_eq!(
            merged
                .variables
                .iter()
                .map(|a| a.name.as_str())
                .collect::<Vec<_>>(),
            ["A", "B"]
        );
    }

    #[test]
    fn patch_keeps_local_movers_with_wildcard() {
        let incoming_source = ELVUI
            .replace(r#"["x"] = 12"#, r#"["x"] = 999"#)
            .replace(r#"["y"] = -40"#, r#"["y"] = 999"#)
            .replace(r#"["scale"] = 1.1"#, r#"["scale"] = 2.5"#);
        let incoming = blob_from(&incoming_source, &["ElvDB"]);
        let result = patch_keys(ELVUI, &incoming, &["ElvDB.profiles.*.movers"]).unwrap();
        assert!(result.changed);
        assert_eq!(
            result.preserved_paths,
            [
                "ElvDB.profiles.Default.movers",
                "ElvDB.profiles.Alternate.movers"
            ]
        );
        let file = parse_lua(&result.source).unwrap();
        let LuaValue::Table(merged) = &file.variables[0].value else {
            panic!("expected a table")
        };
        assert_eq!(
            get_in(
                &LuaValue::Table(merged.clone()),
                &[
                    LuaKey::Str("profiles".into()),
                    LuaKey::Str("Default".into()),
                    LuaKey::Str("movers".into()),
                    LuaKey::Str("Minimap".into()),
                    LuaKey::Str("x".into()),
                ]
            ),
            Some(&LuaValue::Number(12.0))
        );
        assert_eq!(
            get_in(
                &LuaValue::Table(merged.clone()),
                &[
                    LuaKey::Str("profiles".into()),
                    LuaKey::Str("Alternate".into()),
                    LuaKey::Str("movers".into()),
                    LuaKey::Str("Minimap".into()),
                    LuaKey::Str("y".into()),
                ]
            ),
            Some(&LuaValue::Number(64.0))
        );
        assert_eq!(
            get_in(
                &LuaValue::Table(merged.clone()),
                &[
                    LuaKey::Str("profiles".into()),
                    LuaKey::Str("Default".into()),
                    LuaKey::Str("bags".into()),
                    LuaKey::Str("scale".into()),
                ]
            ),
            Some(&LuaValue::Number(2.5))
        );
    }

    #[test]
    fn patch_star_does_not_cross_segments() {
        let incoming_source = ELVUI.replace(r#"["x"] = 12"#, r#"["x"] = 999"#);
        let incoming = blob_from(&incoming_source, &["ElvDB"]);
        let result = patch_keys(ELVUI, &incoming, &["ElvDB.*.movers"]).unwrap();
        assert!(result.preserved_paths.is_empty());
        let file = parse_lua(&result.source).unwrap();
        let LuaValue::Table(merged) = &file.variables[0].value else {
            panic!("expected a table")
        };
        assert_eq!(
            get_in(
                &LuaValue::Table(merged.clone()),
                &[
                    LuaKey::Str("profiles".into()),
                    LuaKey::Str("Default".into()),
                    LuaKey::Str("movers".into()),
                    LuaKey::Str("Minimap".into()),
                    LuaKey::Str("x".into()),
                ]
            ),
            Some(&LuaValue::Number(999.0))
        );
    }

    #[test]
    fn patch_preserves_whole_subtree_when_pattern_matches_root() {
        let incoming = blob_from("A = { b = { x = 2 }, c = 2 }\n", &["A"]);
        let result = patch_keys("A = { b = { x = 1 }, c = 1 }\n", &incoming, &["A.b"]).unwrap();
        assert_eq!(result.preserved_paths, ["A.b"]);
        let file = parse_lua(&result.source).unwrap();
        let LuaValue::Table(merged) = &file.variables[0].value else {
            panic!("expected a table")
        };
        assert_eq!(
            get_in(
                &LuaValue::Table(merged.clone()),
                &[LuaKey::Str("b".into()), LuaKey::Str("x".into())]
            ),
            Some(&LuaValue::Number(1.0))
        );
        assert_eq!(
            get(merged, &LuaKey::Str("c".into())),
            Some(&LuaValue::Number(2.0))
        );
    }

    #[test]
    fn patch_matches_numeric_key_segments() {
        let target = "A = { [1] = { movers = { x = 1 } }, [2] = { movers = { x = 2 } } }\n";
        let incoming = blob_from(
            "A = { [1] = { movers = { x = 9 } }, [2] = { movers = { x = 8 } } }\n",
            &["A"],
        );
        let result = patch_keys(target, &incoming, &["A.1.movers"]).unwrap();
        assert_eq!(result.preserved_paths, ["A.1.movers"]);
        let file = parse_lua(&result.source).unwrap();
        let LuaValue::Table(merged) = &file.variables[0].value else {
            panic!("expected a table")
        };
        assert_eq!(
            get_in(
                &LuaValue::Table(merged.clone()),
                &[
                    LuaKey::Num(1.0),
                    LuaKey::Str("movers".into()),
                    LuaKey::Str("x".into())
                ]
            ),
            Some(&LuaValue::Number(1.0))
        );
        assert_eq!(
            get_in(
                &LuaValue::Table(merged.clone()),
                &[
                    LuaKey::Num(2.0),
                    LuaKey::Str("movers".into()),
                    LuaKey::Str("x".into())
                ]
            ),
            Some(&LuaValue::Number(8.0))
        );
    }

    #[test]
    fn patch_never_imports_blob_only_values_at_ignored_paths() {
        let target = "ElvDB = { profiles = { Default = {} } }\n";
        let incoming = blob_from(
            "ElvDB = { profiles = { Default = { movers = { Minimap = { x = 5 } } }, Other = { movers = { x = 1 } } } }\n",
            &["ElvDB"],
        );
        let result = patch_keys(target, &incoming, &["ElvDB.profiles.*.movers"]).unwrap();
        let file = parse_lua(&result.source).unwrap();
        let LuaValue::Table(merged) = &file.variables[0].value else {
            panic!("expected a table")
        };
        assert_eq!(
            get_in(
                &LuaValue::Table(merged.clone()),
                &[
                    LuaKey::Str("profiles".into()),
                    LuaKey::Str("Default".into()),
                    LuaKey::Str("movers".into()),
                ]
            ),
            None
        );
        assert_eq!(
            get_in(
                &LuaValue::Table(merged.clone()),
                &[
                    LuaKey::Str("profiles".into()),
                    LuaKey::Str("Other".into()),
                    LuaKey::Str("movers".into()),
                    LuaKey::Str("x".into()),
                ]
            ),
            Some(&LuaValue::Number(1.0))
        );
        assert!(result.preserved_paths.is_empty());
    }

    #[test]
    fn patch_returns_original_verbatim_when_unchanged() {
        let target = "-- keep this comment\nA = { x = 1 }\n";
        let incoming = blob_from("A = { x = 1 }\n", &["A"]);
        let result = patch_keys(target, &incoming, &[]).unwrap();
        assert!(!result.changed);
        assert_eq!(result.source, target);
    }

    #[test]
    fn patch_reports_preserved_when_ignored_path_is_only_difference() {
        let incoming = blob_from("A = { b = { x = 2 } }\n", &["A"]);
        let result = patch_keys("A = { b = { x = 1 } }\n", &incoming, &["A.b"]).unwrap();
        assert!(!result.changed);
        assert_eq!(result.preserved_paths, ["A.b"]);
    }

    #[test]
    fn patch_does_not_mutate_blob() {
        let incoming = blob_from("A = { x = 2, fresh = { y = 1 } }\n", &["A"]);
        let before = incoming.variables.clone();
        patch_keys("A = { x = 1 }\n", &incoming, &[]).unwrap();
        assert_eq!(incoming.variables, before);
    }

    #[test]
    fn patch_rejects_wrong_format_and_malformed_ignore_paths() {
        let mut bad = blob_from("A = 1\n", &["A"]);
        bad.format = "other@9".to_string();
        assert!(matches!(
            patch_keys("A = 1\n", &bad, &[]),
            Err(LuaError::InvalidArgument(_))
        ));
        let good = blob_from("A = 1\n", &["A"]);
        assert!(patch_keys("A = 1\n", &good, &["A..b"]).is_err());
        assert!(patch_keys("A = 1\n", &good, &[""]).is_err());
    }

    #[test]
    fn patch_merges_auctionator_config() {
        let incoming = blob_from(
            r#"AuctionatorDB = { ["config"] = { ["showPrices"] = false, ["newOption"] = "on" } }"#,
            &["AuctionatorDB"],
        );
        let result = patch_keys(AUCTIONATOR, &incoming, &[]).unwrap();
        let file = parse_lua(&result.source).unwrap();
        let LuaValue::Table(ref merged) = file
            .variables
            .iter()
            .find(|assignment| assignment.name == "AuctionatorDB")
            .unwrap()
            .value
        else {
            panic!("expected a table")
        };
        let LuaValue::Table(config) = get(merged, &LuaKey::Str("config".into())).unwrap() else {
            panic!("expected a table")
        };
        assert_eq!(config.entries[0].1, LuaValue::Bool(false));
        assert_eq!(
            get(config, &LuaKey::Str("newOption".into())),
            Some(&LuaValue::String("on".into()))
        );
        assert_eq!(
            get(config, &LuaKey::Str("scanDelay".into())),
            Some(&LuaValue::Number(2.0))
        );
    }

    // ---- Config.wtf ----

    #[test]
    fn config_round_trips_golden_fixture_exactly() {
        assert_eq!(
            serialize_config_wtf(&parse_config_wtf(CONFIG_WTF).unwrap()),
            CONFIG_WTF
        );
    }

    #[test]
    fn config_preserves_comments_blanks_and_order() {
        let source =
            "# a comment\n\nSET gxResolution \"1920x1080\"\nSET uiScale 1.25\n\nnot a set line\n";
        let file = parse_config_wtf(source).unwrap();
        assert_eq!(serialize_config_wtf(&file), source);
        assert_eq!(
            file.lines
                .iter()
                .map(|line| matches!(line, ConfigLine::Set { .. }))
                .collect::<Vec<_>>(),
            [false, false, true, true, false, false]
        );
    }

    #[test]
    fn config_normalizes_crlf_to_lf() {
        assert_eq!(
            serialize_config_wtf(&parse_config_wtf("SET a 1\r\nSET b 2\r\n").unwrap()),
            "SET a 1\nSET b 2\n"
        );
    }

    #[test]
    fn config_parses_typed_values_and_last_wins() {
        let file = parse_config_wtf(
            "SET gxResolution \"1920x1080\"\nSET uiScale 1.25\nSET videoQuality 10\nSET someFlag true\nSET otherFlag false\nSET accountName \"Player One\"\n",
        )
        .unwrap();
        assert_eq!(
            get_config_value(&file, "gxResolution"),
            Some(&ConfigValue::Str("1920x1080".into()))
        );
        assert_eq!(
            get_config_value(&file, "uiScale"),
            Some(&ConfigValue::Num(1.25))
        );
        assert_eq!(
            get_config_value(&file, "videoQuality"),
            Some(&ConfigValue::Num(10.0))
        );
        assert_eq!(
            get_config_value(&file, "someFlag"),
            Some(&ConfigValue::Bool(true))
        );
        assert_eq!(
            get_config_value(&file, "otherFlag"),
            Some(&ConfigValue::Bool(false))
        );
        assert_eq!(
            get_config_value(&file, "accountName"),
            Some(&ConfigValue::Str("Player One".into()))
        );
        assert_eq!(get_config_value(&file, "absent"), None);
        let dup = parse_config_wtf("SET uiScale 1.0\nSET uiScale 1.5\n").unwrap();
        assert_eq!(
            get_config_value(&dup, "uiScale"),
            Some(&ConfigValue::Num(1.5))
        );
    }

    #[test]
    fn config_empty_file() {
        let file = parse_config_wtf("").unwrap();
        assert!(file.lines.is_empty());
        assert_eq!(serialize_config_wtf(&file), "");
    }

    #[test]
    fn config_set_updates_every_occurrence_and_appends() {
        let mut file = parse_config_wtf(
            "SET gxResolution \"1280x720\"\nSET gxResolution \"1280x720\"\nSET uiScale 1.0\n",
        )
        .unwrap();
        set_config_value(
            &mut file,
            "gxResolution",
            ConfigValue::Str("1920x1080".into()),
        );
        assert_eq!(
            serialize_config_wtf(&file),
            "SET gxResolution \"1920x1080\"\nSET gxResolution \"1920x1080\"\nSET uiScale 1.0\n"
        );
        let mut file = parse_config_wtf("SET uiScale 1.0\n").unwrap();
        set_config_value(&mut file, "camDistanceMax", ConfigValue::Num(500.0));
        assert_eq!(
            serialize_config_wtf(&file),
            "SET uiScale 1.0\nSET camDistanceMax 500\n"
        );
    }

    #[test]
    fn config_set_keeps_number_like_strings_quoted() {
        let mut file = parse_config_wtf("SET uiScale 1.0\n").unwrap();
        set_config_value(
            &mut file,
            "gxWindowedMode",
            ConfigValue::Str("false".into()),
        );
        set_config_value(
            &mut file,
            "gxRefreshRate",
            ConfigValue::Str("00000000".into()),
        );
        assert_eq!(
            serialize_config_wtf(&file),
            "SET uiScale 1.0\nSET gxWindowedMode \"false\"\nSET gxRefreshRate \"00000000\"\n"
        );
    }

    #[test]
    fn config_set_round_trips_through_parse() {
        let mut file = parse_config_wtf("SET gxResolution \"1920x1080\"\n").unwrap();
        set_config_value(
            &mut file,
            "gxResolution",
            ConfigValue::Str("2560x1440".into()),
        );
        let reparsed = parse_config_wtf(&serialize_config_wtf(&file)).unwrap();
        assert_eq!(
            get_config_value(&reparsed, "gxResolution"),
            Some(&ConfigValue::Str("2560x1440".into()))
        );
    }
}
