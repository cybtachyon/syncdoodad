# TASK-005 — Docs: release process in README + Status updates

## Objective

1. **README release instructions (new requirement).** Add a clear
   "Releasing" section to `README.md` (check existing structure first;
   add near the top-level flow, not buried) explaining, in order:
   - Prerequisites: `pnpm install`, NSH 0.10.1, Inno Setup 6
     (`winget install --exact --id JRSoftware.InnoSetup --version
     6.7.3`), Windows runner.
   - How versioning works: bump **major/minor only** in
     `package.json` (and `nsh.json` `version`/`build` if it diverges);
     the **patch is automatic** = `git rev-list --count HEAD`, and
     `--build` is `((major*100)+minor)*10000+patch`. Never hand-edit
     a patch number. Example: `package.json` `0.2.0` at commit count
     42 → release `0.2.42`.
   - Local dry run: `generate.ts` then `package-windows.ts --arch x64`,
     verify `release/SHA256SUMS`.
   - Publishing: commit, push `main`, create/annotate the tag
     `v<major>.<minor>.<commitCount>` (compute the count first with
     `git rev-list --count HEAD` — the tag name must match the
     combinatorial version), push the tag (`git push origin v…`);
     the `v*` push triggers `release.yml`. Alternatively use
     `workflow_dispatch` with an existing tag. Note: pushing a tag
     is a maintainer decision; unsigned artifacts; Linux/macOS
     binary packaging is deferred (no Linux/macOS artifacts yet).
   - What the workflow publishes: Windows x64 + arm64 NSH zip +
     Inno Setup 6 installer, SHA256SUMS-verified.
2. **`docs/architecture.md` Status table:** update the "Release
   artifacts" row — Windows-only NSH native zip + Inno Setup 6
   installer via `scripts/package-windows.ts` + `nsh package
   --target windows`; headless JS-bundle archives dropped from
   releases; Linux/macOS binary packaging deferred. Keep
   unsigned/no-`.nshpkg`/signing-deferred statements true.
3. **`AGENTS.md` CI/release-flow paragraph:** record the new flow
   (verify → Windows NSH build with Inno Setup 6 →
   `package-windows.ts` → publish only) and the combinatorial
   versioning rule. Do not rewrite unrelated guidance.

## Definition of Done

- [ ] README has a self-contained Releasing section with the exact
      commands above, in order.
- [ ] `docs/architecture.md` and `AGENTS.md` accurately describe the
      shipped Windows-only flow and combinatorial versioning.
- [ ] No doc claims the installer/exe is signed, that `ext/` is wired
      into the host, or that the NSH exe drives the headless worker.
- [ ] `prek run --all-files` passes.
- [ ] Committed (task checkbox checked in `PLAN-windows-nsh.md`).
