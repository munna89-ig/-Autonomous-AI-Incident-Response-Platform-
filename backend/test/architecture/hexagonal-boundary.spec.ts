import { realpathSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const root = realpathSync('src/domain');
const configFile = ts.readConfigFile('tsconfig.json', (file) =>
  ts.sys.readFile(file),
);
const { options } = ts.parseJsonConfigFileContent(
  configFile.config,
  ts.sys,
  process.cwd(),
);

function violations(file: string, source: string) {
  const issues: string[] = [];
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  function check(specifier: ts.Node | undefined) {
    const name =
      specifier && ts.isStringLiteralLike(specifier)
        ? specifier.text
        : undefined;
    const resolved =
      name && ts.resolveModuleName(name, file, options, ts.sys).resolvedModule;
    const target = resolved
      ? path.relative(root, realpathSync(resolved.resolvedFileName))
      : undefined;
    if (
      !target ||
      path.isAbsolute(target) ||
      target.split(path.sep)[0] === '..'
    ) {
      issues.push(`${file}: ${name ?? 'non-literal module lookup'}`);
    }
  }
  function visit(node: ts.Node) {
    if (
      ts.isImportDeclaration(node) ||
      (ts.isExportDeclaration(node) && node.moduleSpecifier)
    )
      check(node.moduleSpecifier);
    if (ts.isExternalModuleReference(node)) check(node.expression);
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      check(node.argument.literal);
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === 'require'))
    )
      check(node.arguments[0]);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  for (const ref of [...ast.referencedFiles, ...ast.typeReferenceDirectives])
    issues.push(`${file}: reference ${ref.fileName}`);
  return issues;
}

it('keeps imports and re-exports in every domain module inside the pure core', () => {
  const files = ts.sys.readDirectory(root, [
    '.ts',
    '.tsx',
    '.mts',
    '.cts',
    '.js',
    '.mjs',
    '.cjs',
  ]);
  expect(files.length).toBeGreaterThan(0);
  expect(
    files.flatMap((file) => violations(file, ts.sys.readFile(file)!)),
  ).toEqual([]);
});

it('detects an adapter re-export, SDK type dependency and dynamic import', () => {
  const file = path.join(root, 'boundary-probe.ts');
  expect(
    violations(
      file,
      [
        "export * from '../../adapters/driven/persistence/entities.js';",
        "import type { DataSource } from 'typeorm';",
        'void import(x);',
      ].join('\n'),
    ),
  ).toHaveLength(3);
});
