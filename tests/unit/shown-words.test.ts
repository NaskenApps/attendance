import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = path.join(__dirname, "..", "..");
const files = (dir: string, kind: RegExp): string[] =>
  readdirSync(path.join(root, dir)).flatMap((name) => {
    const file = path.join(dir, name);
    return statSync(path.join(root, file)).isDirectory() ? files(file, kind) : kind.test(name) ? [file] : [];
  });

/** Text in a source file: strings, templates with … for each value, and what is between tags. Comments and names aren't text. */
function texts(file: string, source: string) {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) found.push(node.text);
    else if (ts.isTemplateExpression(node)) found.push([node.head.text, ...node.templateSpans.map(({ literal }) => literal.text)].join("…"));
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  return found;
}

/** The person is "the CEO". What stays is GitHub's own word, a query sent to GitHub, the guide's old address, and "owner" alone, a name in the code. */
const allowed = [/owner\/name/g, /\bAn owner of \S+ on GitHub\b/g, /^query\([\s\S]*$/g, /^\/knowledge\/guide\/owner$/g, /^owner$/g];
const saysOwner = (text: string) => /\bowners?\b/i.test(allowed.reduce((rest, one) => rest.replace(one, ""), text));

describe("text people can read calls the CEO the CEO", () => {
  it("in the app and its emails and downloads", () => {
    const code = ["app", "components", "lib"].flatMap((dir) => files(dir, /\.tsx?$/)).filter((file) => file !== path.join("lib", "database.types.ts"));
    expect(code.length).toBeGreaterThan(200);
    expect(code.flatMap((file) => texts(file, readFileSync(path.join(root, file), "utf8")).filter(saysOwner).map((text) => `${file}: ${text.trim()}`))).toEqual([]);
  });

  it("in the guide", () => {
    for (const file of files("docs/guide", /\.md$/)) expect(readFileSync(path.join(root, file), "utf8").split("\n").filter(saysOwner), file).toEqual([]);
  });

  it("and the check finds the word where people would read it, and lets GitHub's through", () => {
    const sample = 'const a = { owner: "Owner" }; const b = <p title="Ask the owner">The owners decide {`Sent to ${x}, the owner`}</p>; // the owner';
    expect(texts("sample.tsx", sample).filter(saysOwner)).toEqual(["Owner", "Ask the owner", "The owners decide ", "Sent to …, the owner"]);
    expect(["As owner/name, such as a/b", "An owner of … on GitHub has to install it", "owner"].filter(saysOwner)).toEqual([]);
  });
});
