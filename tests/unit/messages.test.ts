import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "@/lib/markdown";
import { answerKey, isAfter, keepChosen, knownNames, matchPeople, mentionBeing, merge, messageLength, readMentions, toTyped, withNames, workItemFrom, type Message } from "@/lib/messages";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const people = [
  { id: id(1), name: "Priya" },
  { id: id(2), name: "Priya Example" },
  { id: id(3), name: "Ravi (A+)" },
  { id: id(4), name: "Asha Rao" },
];
const message = (n: number, more: Partial<Message> = {}): Message => ({
  id: id(n), author_id: id(90), author: "Omar", body: `Text ${n}`, at: `2026-12-26T10:00:${String(n).padStart(2, "0")}+00:00`,
  edited: false, changed_at: `2026-12-26T10:00:${String(n).padStart(2, "0")}+00:00`, mentions: {}, reply: null, ...more,
});
const bodies = (list: Message[]) => list.map(({ body }) => body);

describe("mentions", () => {
  const team = [
    { id: id(1), name: "Sandesh Example" },
    { id: id(2), name: "Priya Example" },
    { id: id(3), name: "Ravi (A+)" },
    { id: id(4), name: "Anne-Marie O'Neil" },
    { id: id(5), name: "अनिता राव" },
  ];
  const read = (text: string, list = team) => {
    const { body, unclear } = readMentions(text, knownNames(list));
    return unclear.length > 0 ? unclear.map(({ typed, people }) => [typed, people.map(({ name }) => name)]) : body;
  };

  it("are found when typed: the full name, its first words or one word of it, in any case", () => {
    for (const typed of ["@Sandesh Example", "@sandesh example", "@SANDESH", "@sandesh", "@Sandesh  example"]) {
      expect(read(`${typed} can you check this`), typed).toBe(`<@${id(1)}> can you check this`);
    }
    expect(read("(@priya), @ravi (a+)! and _@priya_, thanks…@ravi")).toBe(`(<@${id(2)}>), <@${id(3)}>! and _<@${id(2)}>_, thanks…<@${id(3)}>`);
    expect(read("@priya's idea\n@anne-marie o’neil, @o'neil and @अनिता")).toBe(`<@${id(2)}>'s idea\n<@${id(4)}>, <@${id(4)}> and <@${id(5)}>`);
  });

  it("take the longest name that fits, and never part of a longer word", () => {
    const list = [{ id: id(1), name: "Priya" }, { id: id(2), name: "Priya Example" }, { id: id(3), name: "Priya Example Rao" }];
    expect(read("@priya example rao, hi", list)).toBe(`<@${id(3)}>, hi`);
    expect(read("@Priya Exam", list.slice(0, 1))).toBe(`<@${id(1)}> Exam`);
    for (const text of ["@Priyanka", "@Sandeshkumar hello", "@Anne", "@priya_k", "@sand", "@अनि"]) expect(read(text), text).toBe(text);
  });

  it("stay text when nobody fits, and in email and web addresses", () => {
    for (const text of ["@omar hello", "sandesh@example.com", "x_@priya.example", "me@Priya", "a.b+c@sandesh.example", "https://social.example/@sandesh/1", "@sandesh@social.example", "@ sandesh"]) {
      expect(read(text), text).toBe(text);
    }
    expect(read("@sandesh", [])).toBe("@sandesh");
  });

  it("are asked about when several people fit, once for each name", () => {
    expect(read("@example or @EXAMPLE and @ravi")).toEqual([["example", ["Sandesh Example", "Priya Example"]]]);
    const list = [{ id: id(1), name: "Priya Example (one@example.com)" }, { id: id(2), name: "Priya Example (two@example.com)" }, { id: id(3), name: "Priya" }];
    expect(read("@Priya Example", list)).toEqual([["Priya Example", [list[0].name, list[1].name]]]);
    expect(read("@priya", list)).toEqual([["priya", list.map(({ name }) => name)]]);
    const names = knownNames(team);
    const { unclear } = readMentions("@example, @Example", names);
    const answer = (value: string | null) => readMentions("@example, @Example", names, [], { [answerKey(unclear[0])]: value });
    expect(answer(id(2))).toEqual({ body: `<@${id(2)}>, <@${id(2)}>`, unclear: [] });
    expect(answer(null)).toEqual({ body: "@example, @Example", unclear: [] });
  });

  it("chosen from the list are never asked about, wherever they move, until they are changed", () => {
    const names = knownNames(people);
    const stored = `<@${id(1)}> and <@${id(2)}>`;
    const { text, chosen } = toTyped(stored, Object.fromEntries(people.map((person) => [person.id, person.name])));
    expect(text).toBe("@Priya and @Priya Example");
    expect(readMentions(text, names, chosen)).toEqual({ body: stored, unclear: [] });
    // Typed in the middle: both stay. Before them: both move.
    const longer = "@Priya, hello and @Priya Example";
    expect(readMentions(longer, names, keepChosen(text, longer, chosen)).body).toBe(`<@${id(1)}>, hello and <@${id(2)}>`);
    expect(readMentions(`Hi ${text}`, names, keepChosen(text, `Hi ${text}`, chosen)).body).toBe(`Hi ${stored}`);
    // A letter straight after it, or one taken out of it, makes it typed text.
    expect(readMentions("@Priyanka and", names, keepChosen("@Priya and", "@Priyanka and", chosen.slice(0, 1))).body).toBe("@Priyanka and");
    expect(keepChosen(text, text.replace("@Priya ", "@Pria "), chosen)).toEqual([{ start: 10, end: 24, id: id(2) }]);
    expect(readMentions("@Priya", names).unclear).toHaveLength(1);
    // Someone who can't be named any more keeps their mention through an edit.
    const gone = toTyped(`<@${id(77)}> ok`, {});
    expect(readMentions(gone.text, names, gone.chosen).body).toBe(`<@${id(77)}> ok`);
  });

  it("count as one character, and come back as names", () => {
    const body = `Hi <@${id(2)}>`;
    expect(messageLength(body)).toBe(4);
    expect(withNames(body, { [id(2)]: "Priya Example" })).toBe("Hi @Priya Example");
  });

  it("are offered while a name is typed after @", () => {
    expect(mentionBeing("Hi @As", 6)).toEqual({ start: 3, query: "As" });
    expect(mentionBeing("Hi @Asha R", 10)).toEqual({ start: 3, query: "Asha R" });
    expect(mentionBeing("mail a@b", 8)).toBeNull();
    expect(mentionBeing("@As\nnext", 8)).toBeNull();
    expect(matchPeople(people, "ra").map(({ name }) => name)).toEqual(["Ravi (A+)", "Asha Rao"]);
    expect(matchPeople(people, "asha r").map(({ name }) => name)).toEqual(["Asha Rao"]);
    expect(matchPeople(people, "zz")).toEqual([]);
  });
});

describe("putting together what was fetched and what is shown", () => {
  it("keeps each message once, in the order sent, in its latest state", () => {
    const shown = [message(1), message(2)];
    const edited = message(2, { body: "Fixed", changed_at: "2026-12-26T10:01:00+00:00" });
    const next = merge(shown, [message(4), edited, message(3), message(1)]);
    expect(bodies(next)).toEqual(["Text 1", "Fixed", "Text 3", "Text 4"]);
    // The older state can come again within the 10 seconds that overlap.
    expect(bodies(merge(next, [message(2)]))).toEqual(["Text 1", "Fixed", "Text 3", "Text 4"]);
    // Two at the same moment are both kept.
    expect(merge([message(5)], [message(6, { at: message(5).at })])).toHaveLength(2);
  });

  it("never puts a message after itself, or a channel with one new message would stay unread", () => {
    expect([isAfter(message(1), message(1)), isAfter(message(2), message(1)), isAfter(message(1), message(2))]).toEqual([false, true, false]);
    expect(isAfter(message(2, { at: message(1).at }), message(1))).toBe(true);
  });

  it("leaves no gap while later messages are still to be loaded", () => {
    const next = merge([message(1), message(3)], [message(9), message(3, { body: null, changed_at: "2026-12-26T10:01:00+00:00" })], { append: false });
    expect(bodies(next)).toEqual(["Text 1", null]);
  });

  it("takes a deleted text out of the answers to it", () => {
    const answer = message(2, { reply: { id: id(1), author: "Omar", text: "Text 1" } });
    const [, after] = merge([message(1), answer], [message(1, { body: null, changed_at: "2026-12-26T10:01:00+00:00" })]);
    expect(after.reply).toEqual({ id: id(1), author: "Omar", text: null });
    // Also when the quoted message itself isn't on the page.
    expect(merge([answer], [message(1, { body: null })], { append: false }).at(-1)?.reply?.text).toBeNull();
  });
});

describe("a work item from a message", () => {
  it("has the first line as its title, and the text with a link back", () => {
    const { title, details } = workItemFrom(message(1, { body: `Ask <@${id(4)}>\nabout the hall`, mentions: { [id(4)]: "Asha Rao" } }), "https://app.example/messages/x?m=y");
    expect(title).toBe("Ask @Asha Rao");
    expect(details).toBe("Ask @Asha Rao\nabout the hall\n\nFrom a message by Omar: https://app.example/messages/x?m=y");
  });

  it("fits the form, however long the message", () => {
    const { title, details } = workItemFrom(message(1, { body: "word ".repeat(800) }), "https://app.example/m");
    expect(title.length).toBeLessThanOrEqual(200);
    expect(details.length).toBeLessThanOrEqual(4000);
    expect(details.endsWith("https://app.example/m")).toBe(true);
  });
});

describe("a message's text", () => {
  const html = (source: string, mentions: Record<string, string> = {}) => renderToStaticMarkup(createElement(Markdown, { source, mentions }));

  it("keeps line breaks, links web addresses and shows no images or headings", () => {
    expect(html("one\ntwo")).toContain('<p class="whitespace-pre-line">one\ntwo</p>');
    expect(html("See https://example.com/a_b, now")).toContain('<a class="link" href="https://example.com/a_b" target="_blank" rel="noreferrer">https://example.com/a_b</a>, now');
    expect(html("![cat](https://example.com/cat.png)")).not.toContain("<img");
    expect(html("# Big")).toContain('<p class="font-medium">Big</p>');
    expect(html("[x](javascript:alert(1))")).not.toContain("href");
  });

  it("shows a mention's name as it is, whatever is in it", () => {
    const tricky = "**x** <b>[a](https://evil.example)";
    expect(html(`Hi <@${id(1)}>`, { [id(1)]: tricky })).toContain('<span class="font-medium text-primary">@**x** &lt;b&gt;[a](https://evil.example)</span>');
    expect(html(`Hi <@${id(1)}> \`<@${id(1)}>\``)).toContain('@someone</span> <code>@someone</code>');
  });

  it("marks the viewer's own name apart from other people's, by its shape and not only its colour", () => {
    const names = { [id(1)]: "Priya", [id(2)]: "Ravi" };
    const text = renderToStaticMarkup(createElement(Markdown, { source: `<@${id(1)}> <@${id(2)}>`, mentions: names, me: id(1) }));
    expect(text).toMatch(/<mark class="[^"]*bg-primary[^"]*">@Priya<\/mark> <span class="font-medium text-primary">@Ravi<\/span>/);
  });

  it("leaves other pages as they were", () => {
    const page = renderToStaticMarkup(createElement(Markdown, { source: "# Big\none\ntwo https://example.com" }));
    expect(page).toContain("<h2");
    expect(page).toContain("<p>one two https://example.com</p>");
  });
});

describe("the database stays asleep", () => {
  const root = path.join(__dirname, "..", "..");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => (statSync(path.join(dir, name)).isDirectory() ? files(path.join(dir, name)) : /\.tsx?$/.test(name) ? [path.join(dir, name)] : []));

  it("only the open conversation asks by itself, and never by refreshing the page; Mentions has no timer", () => {
    const code = ["app", "components", "lib"].flatMap((dir) => files(path.join(root, dir))).map((file) => ({ file: path.relative(root, file), text: readFileSync(file, "utf8") }));
    expect(code.filter(({ text }) => text.includes("createPoller(")).map(({ file }) => file).sort()).toEqual(["app/messages/[channel]/conversation.tsx", "lib/message-poller.ts"]);
    const mine = code.filter(({ file }) => file.startsWith("app/messages/") || file.startsWith("lib/message"));
    expect(mine.length).toBeGreaterThan(8);
    const mentions = mine.filter(({ file }) => file.startsWith("app/messages/mentions/"));
    expect(mentions.length).toBeGreaterThan(3);
    for (const { file, text } of mentions) expect(text, file).not.toMatch(/setTimeout|requestAnimationFrame|createPoller/);
    for (const { file, text } of mine) expect(text, file).not.toMatch(/router\.refresh|revalidatePath|setInterval/);
  });
});
