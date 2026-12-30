// TypeScript language service that sees every "x.oph" as a virtual "x.oph.js".
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const norm = p => p.replace(/\\/g, '/');
const toVirtual = p => (/\.oph$/i.test(p) ? norm(p) + '.js' : norm(p));
const toReal = p => (/\.oph\.js$/i.test(p) && !fs.existsSync(p) ? p.slice(0, -3) : p);
const fixImports = text => text.replace(/\.oph\.js(?=['"])/g, '.oph');

function createService(root, getOpenDocument) {
  const files = new Set();
  const options = {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    resolveJsonModule: true,
    allowSyntheticDefaultImports: true,
    maxNodeModuleJsDepth: 2,
  };
  const exists = f => fs.existsSync(toReal(f));
  const read = f => {
    const real = toReal(f);
    const doc = getOpenDocument(real);
    return doc ? doc.text : ts.sys.readFile(real);
  };
  const moduleHost = { fileExists: exists, readFile: read, directoryExists: ts.sys.directoryExists, realpath: p => p };

  function resolve(spec, from) {
    const attempt = s => ts.resolveModuleName(s, from, options, moduleHost).resolvedModule;
    // "./a.oph" resolves directly; "./a" and "./folder" need the fallbacks.
    let found = attempt(spec);
    if (!found && /^(\.|\/)/.test(spec)) found = attempt(spec + '.oph') || attempt(spec.replace(/\/$/, '') + '/index.oph');
    return found;
  }

  const host = {
    ...moduleHost,
    getCompilationSettings: () => options,
    getCurrentDirectory: () => norm(root),
    getDefaultLibFileName: o => ts.getDefaultLibFilePath(o),
    getScriptFileNames: () => [...files].filter(exists),
    getScriptVersion: f => {
      const real = toReal(f);
      const doc = getOpenDocument(real);
      if (doc) return 'open-' + doc.version;
      try { return String(fs.statSync(real).mtimeMs); } catch { return '0'; }
    },
    getScriptSnapshot: f => {
      const text = read(f);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    readDirectory: ts.sys.readDirectory,
    getDirectories: ts.sys.getDirectories,
    resolveModuleNameLiterals: (literals, from) => literals.map(l => ({ resolvedModule: resolve(l.text, from) })),
  };

  return {
    ts,
    ls: ts.createLanguageService(host),
    add: f => files.add(toVirtual(f)),
    remove: f => files.delete(toVirtual(f)),
  };
}

module.exports = { createService, toVirtual, toReal, fixImports };
