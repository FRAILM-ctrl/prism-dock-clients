/** Tracks asynchronous work until its real completion, including non-abortable writes and dialogs. */
export class OwnedJobs {
  #pending = new Set()

  /** Register before starting an operation, including synchronous re-entry.
   * @param operation Work owned by the caller's current lifecycle.
   * @returns The operation's original result or failure.
   */
  run(operation) {
    const job = Promise.withResolvers()
    this.#pending.add(job.promise)
    const remove = () => this.#pending.delete(job.promise)
    void job.promise.then(remove, remove)
    try { job.resolve(operation()) } catch (error) { job.reject(error) }
    return job.promise
  }

  /** Wait for all registered work and any work it registers before settling.
   * @returns A promise that resolves when no owned operation remains.
   */
  async idle() {
    while (this.#pending.size) await Promise.allSettled([...this.#pending])
  }
}
