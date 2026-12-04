# Filesystem

A SillyTavern **server plugin** that gives your character a few folders of their own. Originally made by Shikaku; adapted for sharing by Jade Lebeau.

- **Notes** they can read and write, like a journal
- A **library** of books (`.txt` or `.pdf`) they read a part at a time
- **Lorebook files** (`.txt`, `.md`, `.pdf`) they can read
- **Saved web pages** (`.html`) they can read

It doesn't do anything on its own. It's what these extensions use to reach those folders:

- **[Unprompted Messages](https://github.com/jdstarcat/st-unprompted):** goodnight and morning journals, and the `[read:]` and `[readrandom:]` macros
- **[Autonomous Wake](https://github.com/jdstarcat/st-autonomous-wake):** reading books, lorebook files and notes, and writing notes
- **[Thinking Space](https://github.com/jdstarcat/st-thinking-space):** notes

## Install

A server plugin installs differently from a normal extension. It goes on the computer that runs SillyTavern, not through the **Install extension** button.

1. **Turn on server plugins.** Open `config.yaml` in your SillyTavern folder, find `enableServerPlugins`, and set it to `true`:
   ```yaml
   enableServerPlugins: true
   ```
2. **Put the plugin in the `plugins` folder.** Either:
   - **With git:** open a terminal in your SillyTavern folder and run
     ```
     cd plugins
     git clone https://github.com/jdstarcat/st-filesystem
     ```
   - **Without git:** on this page, click **Code → Download ZIP**, unzip it, and move the folder into `SillyTavern/plugins/`.
3. **Install its one dependency** (needed to read PDFs). Open a terminal in the plugin's folder and run
   ```
   npm install
   ```
4. **Restart SillyTavern.** In the server window you should see:
   ```
   [filesystem] Ready. Folders are in .../data/filesystem
   ```

## Where the folders are

Everything lives in one folder inside SillyTavern's `data` folder:

| Folder | What goes in it |
|---|---|
| `data/filesystem/notes` | the character's notes (`.txt`). Created and written by the extensions. |
| `data/filesystem/library` | books you want the character to read: `.txt` or `.pdf`, up to 25 MB. Subfolders are fine. |
| `data/filesystem/lorebooks` | text files: `.txt`, `.md` or `.pdf`. Subfolders are fine. |
| `data/filesystem/webpages` | web pages you saved from your browser (**File → Save page as**, `.html`). |

The folders are created the first time SillyTavern starts with the plugin. To give your character a book, just drop it into `library`.

## Safety

- **Only these four folders can be reached.** Names like `../` or full paths are refused, so nothing else on your computer can be read.
- **Only notes can be written,** and only inside the notes folder, up to 50 KB per note.
- Like the rest of SillyTavern, it's only reachable by people who can use your SillyTavern.

## For extension authors

All endpoints are under `/api/plugins/filesystem`. Long texts come back in parts of 10,000 characters: ask for `chunk=0`, `chunk=1`, … up to `total_chunks - 1`.

| Request | Returns |
|---|---|
| `GET /notes/list` | `{ notes: ["name", "Folder/name", …] }` |
| `GET /notes/read?name=…` | `{ name, content }` |
| `POST /notes/write` with `{ name, content }` | `{ ok, name }`. Replaces the note. Send SillyTavern's request headers (`getRequestHeaders()`), which include the security token. |
| `GET /library/list` | `{ books: [ … ] }` |
| `GET /library/read?name=…&chunk=0` | `{ name, chunk, total_chunks, content }` |
| `GET /library/find?name=…&q=…` | the part where `q` first appears as a heading or phrase: `{ found, chunk, line, snippet, … }` |
| `GET /lorebooks/list` | `{ lorebooks: [ … ] }` |
| `GET /lorebooks/read?name=…&chunk=0` | `{ name, chunk, total_chunks, content }` |
| `GET /webpages/list` | `{ pages: [ … ] }` |
| `GET /webpages/read?name=…&chunk=0` | the page's readable text, in parts. A partial name is fine. |

Note names may contain letters, numbers, spaces, `-` and `_` (up to 64 characters), with at most one folder: `Thoughts/Monday`.

## License
BSD 3-Clause. See [LICENSE](LICENSE).
