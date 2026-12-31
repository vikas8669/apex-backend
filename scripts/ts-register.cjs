'use strict';

const fs = require('node:fs');
const ts = require('typescript');

const originalCompile = require.extensions['.ts'];
require.extensions['.ts'] = function compileTs(module, filename) {
  if (filename.includes('node_modules')) {
    return originalCompile ? originalCompile(module, filename) : undefined;
  }
  const source = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true,
      resolveJsonModule: true,
    },
  });
  module._compile(outputText, filename);
};
