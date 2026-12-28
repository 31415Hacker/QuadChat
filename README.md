# QuadChat

## Mobile notifications

Closed-app mobile notifications use Firebase Cloud Messaging (FCM). In Firebase
Console, open Project settings → Cloud Messaging → Web Push certificates and
generate or select a certificate. Set its **public** key as
`VITE_FIREBASE_VAPID_KEY` in the web deployment; never put the private key in
the client. Enable the FCM Registration API and Cloud Messaging API for the
Firebase project, and allow the Worker's existing Firebase service account to
send messages. Rebuild the web app after configuring the public key.

Members must allow notifications in QuadChat and in their browser. On iOS,
Web Push requires adding QuadChat to the Home Screen and opening it from there.
Web Push delivery depends on the browser and device notification settings.
Encrypted messages are delivered to a closed app without their contents; in
mentions-only mode, encrypted messages are suppressed when the companion
cannot verify a mention.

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
