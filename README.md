# QuadChat

## Message formatting shortcuts

In the message composer, select text and use a shortcut to wrap it in formatting.
Use the same shortcut again to remove the markers. With no selection, the
shortcut inserts the markers and places the cursor between them.

| Formatting | Windows / Linux | macOS | Syntax |
| --- | --- | --- | --- |
| Bold | Ctrl+B | Cmd+B | `**text**` |
| Italic | Ctrl+I | Cmd+I | `*text*` |
| Strikethrough | Ctrl+Shift+X | Cmd+Shift+X | `~~text~~` |
| Inline code | Ctrl+Shift+E | Cmd+Shift+E | `` `text` `` |

Start a line with `# `, `## `, or `### ` to create a heading. Headings can
also contain inline formatting such as bold text and links.
For inline bold, italic, strikethrough, and code, keep the text directly against
the markers and separate the formatted part from surrounding text with
whitespace (or place it at the start or end of the message).

For a multiline code block, put triple backticks before the code and on their
own line after it. The opening backticks may follow text on the same line, and
an optional language name may follow them. There is no
keyboard shortcut for code blocks; the inline-code shortcut only formats a
single line. Highlight.js provides language highlighting for hundreds of
language names and aliases, such as `js` and `javascript`; unknown languages
are displayed as plain text.

````text
Example: ```js
console.log("Hello, QuadChat!");
```
````

Press Enter to send a message or Shift+Enter to insert a newline.
Press Ctrl+/ (Cmd+/ on macOS) in QuadChat to view the keyboard shortcuts.
