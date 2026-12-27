# Importing skills

Open **Settings → Tools → Skills → Import**. Enter a source, click **Check source**, select the skills, then click **Install**. Installed skills are enabled immediately for the next message and persist across restarts and app upgrades. They live under `~/.monaw/skills`, or the `skills` folder of a configured `MONAW_HOME`.

Supported sources:

- Public GitHub repositories: `owner/repo` or `https://github.com/owner/repo`.
- GitHub skill folders and SKILL.md links: `https://github.com/owner/repo/tree/main/skills/example` or the corresponding `/blob/main/skills/example/SKILL.md` URL.
- A local skill folder, a collection of skill folders, or a path to its SKILL.md. Browse opens the native desktop folder picker.
- ZIP archives and individual SKILL.md uploads. Uploads are limited to 6 MB; folders and downloaded/extracted files are limited to 25 MB and 2,000 entries. Use a local folder or upload only the selected skill when a repository is too large. For branch names containing an unescaped slash, use a ZIP or local folder.

A portable skill contains a UTF-8 `SKILL.md` with YAML `name` and `description` fields, followed by its instructions. The name uses lowercase letters, digits, and hyphens and is at most 64 characters; descriptions are at most 1,024 characters. Optional scripts, references, and assets inside the skill folder are preserved. Monaw supplies the installed folder path to the model so it can resolve these relative paths.

Installation previews use a snapshot of the source and expire after 15 minutes. Existing and built-in skill names cannot be overwritten. Imported packages are treated as instruction skills: installation does not run their scripts, load `tools.py` as a native Monaw module, grant their `allowed-tools` requests, or install external dependencies. File access and script execution continue through Monaw's normal permissions.

## Use a skill in chat

Type `/` anywhere in a message to list the enabled skills: the ones you imported or created first, then Monaw's browser use, computer use, and skill creator. Its other built-in skills, such as files and web search, are not listed because Monaw uses them by itself. Type part of a name to filter, and choose with the pointer or the arrow keys and Enter or Tab. The skill becomes a removable chip; whatever you already typed stays as it is, and you can keep writing before you send. You can combine several skills and connected apps.

Choosing a skill tells Monaw to use it for this message. It does not add permissions.

You do not have to choose. Monaw sees the name and description of each skill you added, and looks for a fitting one before it starts a task. It loads the full instructions with its `skill_search` tool only when the skill is needed, so many installed skills do not fill every request. A clear description that says when to use the skill helps Monaw find it. The instructions of Monaw's built-in skills are always loaded.

If a skill you turned off would fit the task, Monaw may mention it once at the end. It cannot turn a skill on.

Skills need the full tools. A local model set to essential tools or chat only cannot use them. Turn skills on and off under **Settings → Tools → Skills**.

## Visual results

When Monaw makes a web page or a PowerPoint deck, it looks at the result before it finishes, fixes visible problems, and looks again. If it could not look, it is asked to tell you so.

It uses the `preview_file` tool, which shows:

- **Web pages** in a separate, hidden Chrome or Edge with an empty profile, at desktop and phone size. A long page is shown in several parts, up to 6,000 px, so its text stays readable. It also reports script errors, missing files, and sideways scrolling, and measures the typography: text under 12 px, weak contrast, text that is cut off or overlaps, and lines that are too long. If something measured is still there when Monaw is about to finish, it is asked once more to fix it or tell you why it is meant to be that way. The page can load only files from its own folder that Monaw may read, and it has no internet access, so fonts or images from other sites are missing in the preview.
- **PowerPoint decks** through a copy opened in the installed PowerPoint, up to 18 slides.
- **Pictures**, made smaller to save tokens.

The pictures go to the model you selected, like other screenshots, and stay in the browser screenshots folder with them. A design skill you added, such as one for your house style, still helps: Monaw loads it when it fits. The reasoning effort in the chat composer matters too; the lowest level gives quick, simpler results.

## Mention a project file

Type `@` anywhere in a message to list the files and folders of the conversation's working folder, and keep typing to filter by name or path. Choosing one writes its path into the message, for example `@docs/api.md`. Only the path is added: Monaw opens the file with its normal tools and permissions when it needs to. A model that can only chat cannot open it, so attach the file instead.

The list leaves out dependency, cache and version-control folders, files that usually hold credentials, and links to other places. In a very large folder it says when not every file is listed.

## Plugins from other products

OpenAI/Codex and Claude plugins may bundle portable skills alongside MCP connections, hooks, agents, commands, authentication requirements, and host-specific features. Monaw can import the SKILL.md folders from a public source repository or downloaded archive. This imports the skills, not the complete store plugin.

An independently available MCP server can be configured separately under **Settings → Tools → MCP** using its supported transport and credentials. Store account connections, subscriptions, hooks, and vendor-specific plugin UI are not automatically transferred to Monaw. Monaw does not access either vendor's private marketplace or reuse their account credentials.

References: [Agent Skills specification](https://agentskills.io/specification), [Vercel Skills installation](https://github.com/vercel-labs/skills), [Claude plugin manifest](https://code.claude.com/docs/en/plugins/manifest-reference), and [OpenAI plugins](https://learn.chatgpt.com/docs/plugins).
