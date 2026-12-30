Homelab setup. Basically ideas from ansible + terraform ideas, but implemented in typescript and restate.

# Known issues

- SSH goes through tailscale and might timeout. If that is the case, pause the
  work and ask user go through manual login before continue

# Where to look for documentations

- Resource models, workflow declarations, ownership, adoption and retirement: Read `docs/design/model-design-principles.md` before changes.
- Remote execution and SSH: Read `docs/design/remote-execution.md`.
- Secret handling: Read `docs/design/secret-store.md`.
- Other design decisions and operational playbooks: See `README.md`.
- Before using or changing a model or Zod schema, read the relevant JSDoc. Use LSP hover or read the declaration directly.

Treat repository documentation as authoritative over recalled agent memories.

## Writing documentations

- Use concise words
- Prefer colocation: Document model-specific contracts in JSDoc at the declaration. Cover assumptions, limitations, and behavior the types don’t express.
- Put cross-cutting design and operational guides in docs/
- Control what directories `docs/` have. If it doesn't exist, ask if we really need that new section
- Do not update AGENTS.md. This file is for human to write. But you can suggest changes
- Comments are for non-obvious cases or solutions. Avoid writing behavior from code as comments
- If the behavior is pretty obvious, no code comment are acceptable

# Secrets

Do not read `mise.local.toml` or `OP_SERVICE_ACCOUNT_TOKEN` env. You can use it
but never leak it to transcript.

Agent can use `op` cli and it should be authenticated with the service account.
You should only have access to `homelab` vault only.

For detailed secret design, see `./docs/design/secret-store.md`.

# Working with zod schema

- Prefer extracting schema describing a domain concept in its own schema instead of inlining it.
  For example, extract `UidSchema` for unix uid, even when it is just a simple regex
- Write a jsdoc line for schemas, including object properties when necessary, even when the symbol name is "self descriptive"
- A one-sentence description is usually enough for jsdoc in zod schema
- For a `Foo` type, use `FooSchema` as the zod schema.
- Use `type Foo` if input and output have the same type, or when only the parsed output needs a name
- Use `type FooInput` and `type FooOutput` when the types differ and both are used
