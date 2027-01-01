/** Host-only identities shared by the file projector and the provider adapter. */
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'

/** Copying, serializing, or replaying the handle text must never grant attachment access. */
export const fileOrigins = new WeakMap<object, FileAttachmentRef>()
