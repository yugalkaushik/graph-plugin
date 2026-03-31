# Joplin AI Note Graph (GSoC 2026 PoC)
Preview Video: https://drive.google.com/file/d/13KH5ixCPyDgTTW5PwqZC9oxHtKTYbn8v/view?usp=sharing

Preview Images:
<img width="1848" height="926" alt="Screenshot 2026-03-31 222613" src="https://github.com/user-attachments/assets/76c0b36f-4800-48ff-b3a7-fc3997a12c55" />
<img width="1919" height="1015" alt="Screenshot 2026-03-31 213735" src="https://github.com/user-attachments/assets/bf903dff-9cdb-4d1b-930f-509843045039" />
<img width="1913" height="1017" alt="Screenshot 2026-03-31 213712" src="https://github.com/user-attachments/assets/7a25d6a7-20bd-48e5-879f-b5f273adb288" />


This plugin provides a beautifully rendered, interactive, native-themed graph of your Joplin knowledge base. Instead of solely relying on explicit backlinks (`:/id`), it uses Google's **Gemini embeddings model** locally cached via an SQLite database to dynamically calculate the semantic similarity between all your notes. 

## Features
* **Semantic Note Linking**: Notes containing similar ideas, structures, or concepts are automatically linked using vector similarity, even if you never explicitly interlinked them.
* **Smart Filtering:** Supports explicit links, semantic links, and tag links represented by distinct visualizations.
* **Native Integration:** Fully responsive UI seamlessly mapping to your currently active Joplin **Light** or **Dark** themes.
* **Interactive Tooltips:** Deep-dive into note details by hovering, clicking, or utilizing the interactive side-panel for deep community clusters and centrality scores.
* **Local First cache**: Vectors are computed efficiently using Gemini and cached natively using a local SQlite system within Joplin's plugin structure to prevent unnecessary and costly API hits.
