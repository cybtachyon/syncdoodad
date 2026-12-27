/**
 * Shared flag tokenization for the standalone `scripts/*.ts` CLIs.
 *
 * Each script keeps its own flag names, defaults, validation, and usage
 * text; this module only removes the loop that was previously copy-pasted
 * into every parser: splitting `--flag=value` / `--flag value`, tracking
 * the cursor, and reporting a missing value. Handlers receive a
 * {@link Flag} and decide whether a value is required (via `takeValue()`)
 * or the flag is boolean (`takeValue()` is never called). Unknown names
 * are the handler's decision — every parser rejects them.
 */

export interface Flag {
  /** Flag name without leading dashes or any `=value` suffix. */
  name: string;
  /** The raw token as supplied, including any `=value` suffix. */
  raw: string;
  /** True when the token used the `--flag=value` form. */
  hasInlineValue: boolean;
  /**
   * The flag's value: the inline `=value`, or the next argv token (which
   * is consumed). Throws when neither exists.
   */
  takeValue(): string;
}

export function forEachFlag(argv: readonly string[], handle: (flag: Flag) => void): void {
  for (let index = 0; index < argv.length; index++) {
    const raw = argv[index] as string;
    const equals = raw.indexOf("=");
    const name = equals === -1 ? raw : raw.slice(0, equals);
    const inline = equals === -1 ? undefined : raw.slice(equals + 1);
    handle({
      name,
      raw,
      hasInlineValue: inline !== undefined,
      takeValue: (): string => {
        if (inline !== undefined) return inline;
        const next = argv[index + 1];
        if (next === undefined) throw new Error(`${name} requires a value`);
        index++;
        return next;
      },
    });
  }
}
