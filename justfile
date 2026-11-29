# Use PowerShell on Windows; keep just's default shell on other platforms.
set windows-shell := ["powershell.exe", "-NoProfile", "-Command"]

# List available commands.
default:
    @just --list

# Install frontend dependencies from the lockfile.
install:
    pnpm install --frozen-lockfile

# Run the desktop app (Tauri also starts Vite).
dev *args:
    pnpm tauri dev {{ args }}

# Build the desktop app and installers (Tauri also builds the frontend).
build *args: licenses
    pnpm tauri build {{ args }}

# Run only the frontend development server.
web-dev *args:
    pnpm dev {{ args }}

# Type-check and build the frontend.
web-build:
    pnpm build

# Serve an existing frontend production build.
preview *args:
    pnpm preview {{ args }}

# Check frontend TypeScript types without generating files.
typecheck:
    pnpm exec tsc --noEmit
    pnpm exec tsc --noEmit -p tsconfig.test.json

# Run ESLint on the whole repository (same scope as CI).
lint:
    pnpm lint

# Run frontend tests with Node's built-in test runner.
web-test:
    pnpm test

# Format frontend files and Rust code.
fmt:
    pnpm exec prettier --write .
    cargo +nightly fmt --manifest-path src-tauri/Cargo.toml --all

# Check formatting without modifying files.
fmt-check:
    pnpm exec prettier --check .
    cargo +nightly fmt --manifest-path src-tauri/Cargo.toml --all -- --check

# Check all Rust workspace crates without producing an executable.
rust-check:
    cargo check --manifest-path src-tauri/Cargo.toml --workspace --locked

# Regenerate src/bindings.ts from the Rust commands; fails if it was out of date.
bindings:
    cargo test --manifest-path src-tauri/Cargo.toml --locked --test bindings

# Run Rust tests.
rust-test:
    cargo test --manifest-path src-tauri/Cargo.toml --workspace --locked

# Run Clippy and treat warnings as errors.
clippy:
    cargo clippy --manifest-path src-tauri/Cargo.toml --workspace --locked --all-targets -- -D warnings

# Check Rust dependencies for advisories, licenses, bans, and sources.
deny:
    cargo deny --manifest-path src-tauri/Cargo.toml check

# Verify that package.json, Cargo.toml, and tauri.conf.json declare the same version.
version-check *args:
    node scripts/check-version.mjs {{ args }}

# Verify that SQLite migrations shipped in the latest v* tag are unchanged.
migrations-check:
    node scripts/check-migrations.mjs

# Generate bundled third-party license notices (requires cargo-about).
licenses *args:
    node scripts/generate-licenses.mjs {{ args }}

# Run static checks without modifying files.
check: typecheck lint fmt-check version-check rust-check
