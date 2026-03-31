# Joplin AI Note Graph (GSoC 2026 PoC)
Preview: https://drive.google.com/file/d/13KH5ixCPyDgTTW5PwqZC9oxHtKTYbn8v/view?usp=sharing

This plugin provides a beautifully rendered, interactive, native-themed graph of your Joplin knowledge base. Instead of solely relying on explicit backlinks (`:/id`), it uses Google's **Gemini embeddings model** locally cached via an SQLite database to dynamically calculate the semantic similarity between all your notes. 

## Features
* **Semantic Note Linking**: Notes containing similar ideas, structures, or concepts are automatically linked using vector similarity, even if you never explicitly interlinked them.
* **Smart Filtering:** Supports explicit links, semantic links, and tag links represented by distinct visualizations.
* **Native Integration:** Fully responsive UI seamlessly mapping to your currently active Joplin **Light** or **Dark** themes.
* **Interactive Tooltips:** Deep-dive into note details by hovering, clicking, or utilizing the interactive side-panel for deep community clusters and centrality scores.
* **Local First cache**: Vectors are computed efficiently using Gemini and cached natively using a local SQlite system within Joplin's plugin structure to prevent unnecessary and costly API hits.

## Build Instructions
To build the `.jpl` archive from the source code, please ensure you have NodeJS installed, then run:

\`\`\`bash
npm install
npm run dist
\`\`\`

---
*Created as a Proof of Concept for Google Summer of Code 2026.*
