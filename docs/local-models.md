# Local models

Monaw can chat, and run its agent tools, with a model on your own computer. It connects to a server you run: **Ollama**, **LM Studio**, **llama.cpp** (`llama-server`), or another service with an OpenAI-compatible `/v1/chat/completions` API.

Monaw does not install, download, start, or stop model servers or models. Quitting Monaw leaves your server running.

## Set up a server

How much context to load depends on what you want the model to do. Servers often load models with much less by default.

| Tools | What the model can do | Context to load |
| --- | --- | --- |
| **Full tools** | Everything Monaw can do: files, commands, browser, desktop, connected apps. | 32,768 tokens or more |
| **Essential tools** | Find, search, read, edit, and create text files. | 8,192 tokens or more |
| **Chat only** | Answer in text. | 4,096 tokens or more |

Both tool choices need a model that supports tool calls.

| Server | Start it | Default address |
| --- | --- | --- |
| Ollama | Pull a model, then set the context length in the Ollama app's settings, or start the server with `OLLAMA_CONTEXT_LENGTH` set. `ollama ps` shows the size in use. | `http://127.0.0.1:11434/v1` |
| LM Studio | Load a model with a larger context length, then start the server from the Developer page. | `http://127.0.0.1:1234/v1` |
| llama.cpp | `llama-server -m model.gguf --jinja -c 32768 --alias my-model`. Add `--mmproj` for a model that reads images. | `http://127.0.0.1:8080/v1` |

For Ollama in PowerShell, after quitting the Ollama app:

```powershell
ollama pull qwen3:8b
$env:OLLAMA_CONTEXT_LENGTH = "32768"
ollama serve
```

Use `"8192"` or `"16384"` instead for Essential tools. `qwen3:8b` is an example. Choose a model your computer has the memory for; a larger context also needs more memory.

## Connect Monaw

1. Open **Settings > Connections > Local models**.
2. Choose **Ollama**, **LM Studio**, **llama.cpp**, or **Other server**. Check the address, and give the service a name you will recognize. Add an API key only if your server asks for one.
3. Click **Test connection**. Monaw lists the server's chat models and what the server reports about each. This does not load any model, so a `llama-server` that offers several models reports a model's abilities only after you test or use it.
4. Click **Add** beside a model, or enter its exact ID under **Add a model by ID**.
5. Choose **Full tools**, **Essential tools**, or **Chat only** for the model. The label beside its name shows what chats will really use, and a note explains when that differs from your choice.
6. Click **Test**. Monaw loads the model and asks it to make one harmless tool call. **Cancel test** also stops the work on your server. If the tool call fails, **Use for chat only** turns tools off for that model.
7. Click **Make default**, then **Save changes**.

Added models appear in the model picker under the service's name, for example **Ollama · on this computer**, apart from the cloud connections. A model that you set to Essential tools, or that can only chat, says so there.

## Several services

You can save up to 20 services, for example Ollama and LM Studio on this computer and a server on another one. Each keeps its own name, address, key, models, and options, so the same model ID can be used on two servers with different settings. What Monaw learned about a model is never reused for another service or after the address changes.

- **Names** must be different. You can rename a service at any time; chats and schedules keep working.
- **Keys** are encrypted with your other credentials, separately for each service. They are not written to `settings.json` and are sent only to that service's address. If you change the address, Monaw warns that the saved key will go to the new one.
- **Removing** a service happens when you save, and **Undo** brings it back until then. Its key is deleted too. Chats, scheduled tasks, and Telegram chats that still use one of its models stop with an error that asks you to choose another model. Monaw never picks a replacement, local or cloud. The server and its models are not touched.

Settings from a version with a single local server become the first service, with its address, key, models, options, and default model. Earlier **Tools: Off** becomes **Chat only**.

## What a model can do

The tool choice is yours and is saved for each model. Monaw does not switch it by looking at your message.

**Essential tools** gives the model five file tools with short descriptions and a short set of instructions, so more of a small context is left for your files and the conversation. Permissions, approval requests, verified writes, **Changes**, and Undo work as usual. A tool outside the set cannot run, even if the model asks for it by name. Long files are read in parts sized for the context, and playbooks are used only when you choose one.

Typical sizes before the conversation starts, by Monaw's own token estimate:

| | Instructions and tools | Tool descriptions alone | Smallest context |
| --- | --- | --- | --- |
| Full tools | About 11,400 tokens, or 18,600 with the browser extension | 52 KB with the extension | About 15,000 to 25,000 |
| Essential tools | About 900 tokens | 1.1 KB | About 5,300 |

The smallest context also leaves room for your message and a reply. Your profile, `AGENTS.md` files, memory, and connected apps change these numbers, so Monaw measures them for each chat. A context of 16,384 tokens is not enough for Full tools when many apps are connected.

Monaw uses what the server reports about a model. Its **Options** change that:

| Option | As the server reports | When to change it |
| --- | --- | --- |
| Tool calls | Used only when the server reports tool support. | Choose **Supported** when the server reports nothing and **Test** passed. |
| Images | Sent only when the server reports image support. | Choose **Supported** for a vision model the server does not describe. |
| Context size | The size the server has loaded, or 4,096 when unknown. | Enter the real size when the server does not report it. This does not change the server. |

When a model has no tool support, or too little context for the tools you chose, Monaw answers as **chat only**. It does not switch from Full to Essential tools by itself; the notice suggests it when it would fit. The reply says so, the model picker shows **chat only**, and no tools are offered to the model. The notice is saved with the reply, so it is still there after a restart; replies from versions that did not save it have none. Scheduled and Telegram replies include it in their text. Images are left out, with a notice, when the model cannot read them.

| Feature | Local models |
| --- | --- |
| Streaming text, Stop, conversation history, `/compact`, scheduled tasks, Telegram | Supported |
| Agent tools and approvals | Supported when the model and its context allow it. Reliability depends on the model. |
| Reasoning text | Shown separately when the server or model marks it. It is not added to answers or tool arguments, or sent back to the model. |
| Reasoning effort | Not sent. Set it on the server. |
| Structured output (`response_format`) | Not used. Monaw checks JSON itself and rejects malformed tool calls without running them. |
| Voice input and memory search by meaning | **Automatic** stays off the cloud while your chat model is local. You can still choose OpenAI or Google explicitly, or a local embeddings service for [memory](memory.md#optional-semantic-retrieval). |

## Privacy

- Monaw never switches to a cloud model when the local server is unavailable.
- The address can point to another computer. Monaw then warns you and labels the connection with that host, because your messages, files, and screenshots are sent there.
- Ollama can list models that it forwards to its cloud. Monaw shows where they run and does not use them as local models.
- Tools can still reach the internet when the model uses them, for example web search or connected apps. Your [permissions](permissions.md) apply.

## Troubleshooting

| Message | What to do |
| --- | --- |
| Can't reach the local model server | Start the server and check the address and port, then use **Test connection**. In a paused chat, **Continue** answers the same message once the server is running. |
| Still loading its model | A chat waits for the server by itself. In Settings, try again in a moment. |
| Rejected the API key | Enter the key your server was started with. Local servers usually need none. |
| Chat only | Use a model with tool support, or load it with more context: at least 8,192 tokens for Essential tools, 32,768 for Full tools. With many connected apps, the notice may ask for more. |
| This local service was removed | Choose another model, or add the service again and choose its model. |
| Another service has this name | Give each service its own name. |
| The request is larger than the context | Load the model with more context, or start a new conversation. |
| The model did not answer in time | It may still be loading, or be too large for this computer. Try again or use a smaller model. |
