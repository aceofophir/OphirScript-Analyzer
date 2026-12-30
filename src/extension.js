const vscode = require('vscode');
const path = require('path');
const { createService, toVirtual, toReal, fixImports } = require('./service');

const SELECTOR = { language: 'oph' };
const GLOB = '**/*.{oph,js,mjs,cjs,jsx,ts,tsx}';
const PREFS = {
  includeCompletionsForModuleExports: true,
  includeCompletionsWithInsertText: true,
  importModuleSpecifierEnding: 'js',
  allowRenameOfImportPath: true,
};

function activate(context) {
  const folder = vscode.workspace.workspaceFolders?.[0];
  const root = folder ? folder.uri.fsPath
    : path.dirname(vscode.window.activeTextEditor?.document.uri.fsPath || process.cwd());

  const openDoc = file => {
    const wanted = path.resolve(file);
    const d = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && path.resolve(d.uri.fsPath) === wanted);
    return d && { text: d.getText(), version: d.version };
  };
  const { ts, ls, add, remove } = createService(root, openDoc);

  const ready = vscode.workspace.findFiles(GLOB, '**/{node_modules,dist,build,out}/**', 5000)
    .then(uris => uris.forEach(u => add(u.fsPath)));

  const watcher = vscode.workspace.createFileSystemWatcher(GLOB);
  watcher.onDidCreate(u => { if (!u.fsPath.includes('node_modules')) add(u.fsPath); });
  watcher.onDidDelete(u => remove(u.fsPath));

  const prepare = async doc => {
    await ready;
    add(doc.uri.fsPath);
    return toVirtual(doc.uri.fsPath);
  };
  const at = (doc, pos) => doc.offsetAt(pos);

  // Offsets in any file -> VS Code ranges.
  const rangeIn = (file, span) => {
    const source = ls.getProgram().getSourceFile(file);
    const p = o => { const x = source.getLineAndCharacterOfPosition(o); return new vscode.Position(x.line, x.character); };
    return new vscode.Range(p(span.start), p(span.start + span.length));
  };
  const uriOf = file => vscode.Uri.file(toReal(file));
  const location = x => new vscode.Location(uriOf(x.fileName), rangeIn(x.fileName, x.textSpan));
  const text = parts => ts.displayPartsToString(parts || []);

  const toEdit = changes => {
    const edit = new vscode.WorkspaceEdit();
    for (const c of changes)
      for (const t of c.textChanges) edit.replace(uriOf(c.fileName), rangeIn(c.fileName, t.span), fixImports(t.newText));
    return edit;
  };

  const kind = k => {
    const K = vscode.CompletionItemKind;
    return { function: K.Function, 'local function': K.Function, method: K.Method, class: K.Class, const: K.Constant,
      let: K.Variable, var: K.Variable, 'local var': K.Variable, property: K.Property, keyword: K.Keyword,
      module: K.Module, alias: K.Reference, parameter: K.Variable, script: K.File, directory: K.Folder }[k] || K.Text;
  };
  const symbolKind = k => {
    const S = vscode.SymbolKind;
    return { function: S.Function, method: S.Method, class: S.Class, const: S.Constant, property: S.Property,
      constructor: S.Constructor, module: S.Module }[k] || S.Variable;
  };

  const L = vscode.languages;
  const subs = context.subscriptions;
  subs.push(watcher);

  subs.push(L.registerDefinitionProvider(SELECTOR, {
    async provideDefinition(doc, pos) {
      const f = await prepare(doc);
      return (ls.getDefinitionAtPosition(f, at(doc, pos)) || []).map(location);
    },
  }));

  subs.push(L.registerTypeDefinitionProvider(SELECTOR, {
    async provideTypeDefinition(doc, pos) {
      const f = await prepare(doc);
      return (ls.getTypeDefinitionAtPosition(f, at(doc, pos)) || []).map(location);
    },
  }));

  subs.push(L.registerReferenceProvider(SELECTOR, {
    async provideReferences(doc, pos) {
      const f = await prepare(doc);
      return (ls.getReferencesAtPosition(f, at(doc, pos)) || []).map(location);
    },
  }));

  subs.push(L.registerDocumentHighlightProvider(SELECTOR, {
    async provideDocumentHighlights(doc, pos) {
      const f = await prepare(doc);
      return (ls.getDocumentHighlights(f, at(doc, pos), [f]) || [])
        .flatMap(h => h.highlightSpans.map(s => new vscode.DocumentHighlight(rangeIn(f, s.textSpan))));
    },
  }));

  subs.push(L.registerHoverProvider(SELECTOR, {
    async provideHover(doc, pos) {
      const f = await prepare(doc);
      const info = ls.getQuickInfoAtPosition(f, at(doc, pos));
      if (!info) return;
      const md = new vscode.MarkdownString();
      md.appendCodeblock(fixImports(text(info.displayParts)), 'javascript');
      md.appendMarkdown(text(info.documentation));
      return new vscode.Hover(md, rangeIn(f, info.textSpan));
    },
  }));

  subs.push(L.registerCompletionItemProvider(SELECTOR, {
    async provideCompletionItems(doc, pos) {
      const f = await prepare(doc);
      const offset = at(doc, pos);
      const list = ls.getCompletionsAtPosition(f, offset, PREFS);
      return (list?.entries || []).map(e => {
        const item = new vscode.CompletionItem(e.name, kind(e.kind));
        item.sortText = e.sortText;
        if (e.insertText) item.insertText = e.insertText;
        if (e.replacementSpan) item.range = rangeIn(f, e.replacementSpan);
        if (e.source) item.detail = 'Auto import from ' + fixImports(`'${e.source}'`);
        item.oph = { doc, f, offset, entry: e };
        return item;
      });
    },
    resolveCompletionItem(item) {
      const { doc, f, offset, entry } = item.oph;
      const d = ls.getCompletionEntryDetails(f, offset, entry.name, {}, entry.source, PREFS, entry.data);
      if (!d) return item;
      item.documentation = text(d.documentation);
      if (!d.codeActions) item.detail = text(d.displayParts);
      // Adds the import line when an exported name from another file is picked.
      const edits = (d.codeActions || []).flatMap(a => a.changes).filter(c => c.fileName === f)
        .flatMap(c => c.textChanges.map(t => vscode.TextEdit.replace(rangeIn(f, t.span), fixImports(t.newText))));
      if (edits.length && doc) item.additionalTextEdits = edits;
      return item;
    },
  }, '.', '"', "'", '/'));

  subs.push(L.registerSignatureHelpProvider(SELECTOR, {
    async provideSignatureHelp(doc, pos) {
      const f = await prepare(doc);
      const help = ls.getSignatureHelpItems(f, at(doc, pos), {});
      if (!help) return;
      const result = new vscode.SignatureHelp();
      result.signatures = help.items.map(i => {
        const params = i.parameters.map(p => text(p.displayParts));
        const label = text(i.prefixDisplayParts) + params.join(text(i.separatorDisplayParts)) + text(i.suffixDisplayParts);
        const sig = new vscode.SignatureInformation(label, text(i.documentation));
        sig.parameters = params.map(p => new vscode.ParameterInformation(p));
        return sig;
      });
      result.activeSignature = help.selectedItemIndex;
      result.activeParameter = help.argumentIndex;
      return result;
    },
  }, '(', ','));

  subs.push(L.registerRenameProvider(SELECTOR, {
    async provideRenameEdits(doc, pos, newName) {
      const f = await prepare(doc);
      const found = ls.findRenameLocations(f, at(doc, pos), false, false, { providePrefixAndSuffixTextForRename: true });
      if (!found) return;
      const edit = new vscode.WorkspaceEdit();
      for (const x of found)
        edit.replace(uriOf(x.fileName), rangeIn(x.fileName, x.textSpan), (x.prefixText || '') + newName + (x.suffixText || ''));
      return edit;
    },
  }));

  subs.push(L.registerDocumentSymbolProvider(SELECTOR, {
    async provideDocumentSymbols(doc) {
      const f = await prepare(doc);
      const convert = n => {
        const range = rangeIn(f, n.spans[0]);
        const sym = new vscode.DocumentSymbol(n.text, '', symbolKind(n.kind), range,
          n.nameSpan ? rangeIn(f, n.nameSpan) : range);
        sym.children = (n.childItems || []).map(convert);
        return sym;
      };
      return (ls.getNavigationTree(f).childItems || []).map(convert);
    },
  }));

  subs.push(L.registerWorkspaceSymbolProvider({
    async provideWorkspaceSymbols(query) {
      await ready;
      return ls.getNavigateToItems(query, 200, undefined, true)
        .filter(s => /\.oph\.js$/i.test(s.fileName))
        .map(s => new vscode.SymbolInformation(s.name, symbolKind(s.kind), s.containerName, location(s)));
    },
  }));

  // Quick fixes (e.g. add missing import) and Organize Imports.
  subs.push(L.registerCodeActionsProvider(SELECTOR, {
    async provideCodeActions(doc, range) {
      const f = await prepare(doc);
      const start = at(doc, range.start), end = at(doc, range.end);
      const errors = ls.getSemanticDiagnostics(f).filter(d => d.start <= end && d.start + d.length >= start);
      const actions = errors.flatMap(d => ls.getCodeFixesAtPosition(f, d.start, d.start + d.length, [d.code], {}, PREFS))
        .filter(fix => fix.fixName === 'import' || fix.fixName === 'spelling')
        .map(fix => {
          const a = new vscode.CodeAction(fixImports(fix.description.replace(/\.oph\.js/g, '.oph')), vscode.CodeActionKind.QuickFix);
          a.edit = toEdit(fix.changes);
          return a;
        });
      const organize = new vscode.CodeAction('Organize Imports', vscode.CodeActionKind.SourceOrganizeImports);
      organize.edit = toEdit(ls.organizeImports({ type: 'file', fileName: f }, {}, PREFS));
      return [...actions, organize];
    },
  }));

  subs.push(L.registerDocumentFormattingEditProvider(SELECTOR, {
    async provideDocumentFormattingEdits(doc, o) {
      const f = await prepare(doc);
      const settings = { ...ts.getDefaultFormatCodeSettings('\n'), indentSize: o.tabSize, tabSize: o.tabSize, convertTabsToSpaces: o.insertSpaces };
      return ls.getFormattingEditsForDocument(f, settings)
        .map(t => vscode.TextEdit.replace(rangeIn(f, t.span), t.newText));
    },
  }));

  // Keep import paths correct when a file is renamed or moved.
  subs.push(vscode.workspace.onWillRenameFiles(event => {
    event.waitUntil(ready.then(() => {
      const changes = event.files.flatMap(x =>
        ls.getEditsForFileRename(toVirtual(x.oldUri.fsPath), toVirtual(x.newUri.fsPath), ts.getDefaultFormatCodeSettings('\n'), PREFS));
      return toEdit(changes);
    }));
  }));

  const diagnostics = L.createDiagnosticCollection('oph');
  subs.push(diagnostics);
  const check = async doc => {
    if (doc.languageId !== 'oph' || doc.uri.scheme !== 'file') return;
    const f = await prepare(doc);
    let found = ls.getSyntacticDiagnostics(f);
    if (vscode.workspace.getConfiguration('oph').get('checkTypes')) {
      found = found.concat(ls.getSemanticDiagnostics(f));
    }
    diagnostics.set(doc.uri, found.filter(d => d.start !== undefined).map(d =>
      new vscode.Diagnostic(rangeIn(f, d), ts.flattenDiagnosticMessageText(d.messageText, '\n'), vscode.DiagnosticSeverity.Error)));
  };
  let timer;
  subs.push(
    vscode.workspace.onDidOpenTextDocument(check),
    vscode.workspace.onDidChangeTextDocument(e => { clearTimeout(timer); timer = setTimeout(() => check(e.document), 300); }),
    vscode.workspace.onDidCloseTextDocument(d => diagnostics.delete(d.uri)),
  );
  vscode.workspace.textDocuments.forEach(check);
}

module.exports = { activate, deactivate() {} };
