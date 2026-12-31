---
description: "MyArtHub desktop integration packages for official models, conversation images and client navigation."
kind: "package-group"
---

# myarthub/ — desktop integration

English | [中文](README.zh.md)

## Summary

This group connects the dedicated MyArtHub desktop client to official models, conversation image generation and client navigation. The client package carries the desktop bundle. Shared DSH packages own the model, tool and conversation APIs that it uses.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

The package README describes the desktop requirements and user-visible behavior.

| Package | Role |
|---|---|
| [`client`](client/README.md) | Official model selection, conversation image generation and desktop UI contributions |

<a id="related-documentation"></a>
## Related documentation

- [Desktop distribution](../../apps/myarthub-desktop/README.md) — native application and assembly.
- [LLM streaming](../../docs/subsystems/llm-streaming.md) — shared model requests and adapter APIs.
- [Tools](../../docs/subsystems/tools.md) — scoped registration and tool execution.
- [Conversation](../../docs/subsystems/conversation.md) — conversation and client contribution APIs.

<a id="dev-note"></a>
## Dev Note

None.
