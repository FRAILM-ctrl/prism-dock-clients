---
description: "MyArtHub official model routes and conversation image generation in the dedicated desktop profile."
kind: "package-bundle"
---

# @myarthub/desktop-plugin

English | [中文](README.zh.md)

## Summary

The dedicated MyArtHub client includes this package for official model selection, conversation image generation, video/canvas navigation and account controls. Users keep personal providers and existing conversation selections. The native client supplies Session-bound requests and fee confirmation; a standalone DSH process cannot supply that authority.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

The desktop assembly initializes the reserved profile and mounts the model adapter and default-model entries. Its bundle patch is empty; installing the bundle alone does not configure a standalone profile. Use the [desktop distribution](../../../apps/myarthub-desktop/README.md) to provide the protected native bridge.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The native assembly owns credentials, task receipts and embedded pages. The Host owns the scoped model adapter and image tool. The client half contributes to the existing sidebar, main-panel and tool slots and applies a removable palette layer. Original DSH services remain the providers for local tools and conversation execution.

</details>

<a id="further-exploration"></a>
## Further Exploration

See the [assembly source](../../../apps/myarthub-desktop/src/plugin.mjs) for the tool contract and the [client contribution](../../../apps/myarthub-desktop/src/client-ui.mjs) for image cards and navigation.

<a id="model-experience"></a>
## Model Experience

### Official model and image tool

#### What the model sees

The adapter preserves supported request history, tools, thinking and multimodal fields. The registered `myarthub_generate_image` tool describes single-image generation, native authorization and recovery by the original task. Its schema accepts a prompt and optional size and quality. The tool returns task identity, state, elapsed time and owned image metadata as JSON; it never returns a desktop credential or provider key.

#### Token effect

The tool definition adds input tokens. Completed tool metadata enters the next request only through the original recorded tool result. Palette and navigation changes add no model input.

#### KV Cache effect

Existing logged prefixes remain unchanged. A new tool result appends context; a user-selected model change uses that model's cache. Configuration replacement keeps the active request's adapter snapshot.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The package requires the dedicated native bridge. Historical image recovery requires an intact account-owned operation record and a retained server asset. Real paid provider and macOS acceptance remain separate from local mock qualification.

### Dev Note

None.
