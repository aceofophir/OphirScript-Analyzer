# OphirScript Analyzer

[OphirScript Analyzer](https://marketplace.visualstudio.com/items?itemName=AceBesmonte.OphirScript-Analyzer)

- OphirScript support -- `.oph` files.
- Syntax highlighting, brackets, comments, auto-closing pairs
- Go to Definition (F12 / Ctrl+Click), including on import paths
- `import` / `require` between `.oph` and `.js` files (`'./a.oph'`, `'./a'`, `'./folder'`)
- Completion with auto import, hover, signature help
- Find References, Rename, Outline, workspace symbols
- Format Document, Organize Imports, import path updates on file rename
- Syntax errors (set `oph.checkTypes` for type errors too)

## Install

    code --install-extension ophirscript-analyzer-1.0.1.vsix

## Build

    npm install
    npx @vscode/vsce package -o ophirscript-analyzer-1.0.1.vsix

Note: this is editor support only. It does not run `.oph` files.
Plain `.js` files that import `.oph` are still analyzed by VS Code's built-in
JavaScript support, which does not resolve `.oph`.

