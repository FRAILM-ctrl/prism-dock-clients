// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { RemoteError, responsiveHooks, SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelReasoning } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { TeamProjection } from '@deepseek-ai/dsh-agent-team/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ComponentProps } from 'react'
import type { OwnerOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ModelDirectoryState } from '../src/client/directory.ts'
import { ModelSelect as ModelSelectSlot } from '../src/client/ModelSelect.tsx'
import { en, zh } from '../src/client/locales.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createDocumentPortal } from '@deepseek-ai/dsh-client-ui-renderer/src/client/document-portal.tsx'

/** The renderer's portal into this test document, as a mounted Slot receives it. */
const Portal = createDocumentPortal(document)

function ModelSelect({ team, ...props }: Omit<ComponentProps<typeof ModelSelectSlot>, 'useProjection'> & { team?: boolean }) {
  const projection: TeamProjection | undefined = team === undefined ? undefined : { enabled: team, tasks: [] }
  const useProjection = (_key: 'agentTeam', select?: (value: TeamProjection | undefined) => unknown) =>
    select === undefined ? projection : select(projection)
  return <ModelSelectSlot {...props} useProjection={useProjection} />
}

// The seat's key domain is model ∪ common; the stub mirrors the real lookup
// chain: package dictionary, then common vocabulary, then the key.
const t: ComponentProps<typeof ModelSelect>['t'] = (key, params) => {
  const template = (zh as Record<string, string>)[key]
    ?? (commonZh as Record<string, string>)[key]
    ?? key
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match)
}

const renderLabel: ComponentProps<typeof ModelSelect>['renderSlot'] = (name, owner, options) => {
  if (name === 'conversation.input.model.teamIcon' && 'size' in owner && typeof owner.size === 'number') {
    return <svg data-icon="dsw-icon-agents-outline-regular" width={owner.size} height={owner.size} />
  }
  return options?.fallback ?? null
}

const resolveText: ComponentProps<typeof ModelSelect>['resolveText'] = text => typeof text === 'string' ? text : text.en

const reasoning = {
  efforts: [
    { id: 'low', name: 'Low' },
    { id: 'high', name: 'High' },
    { id: 'max', name: 'Max', description: 'Largest budget' },
  ],
  defaultEffort: 'high',
}

function state(overrides: Partial<ModelDirectoryState> = {}): ModelDirectoryState {
  return {
    current: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    routable: true,
    groups: [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [{
        id: 'deepseek-v4-flash',
        name: 'DeepSeek-V4-Flash',
        description: 'Fast catalog description',
        reasoning,
      }],
    }],
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
    ...overrides,
  }
}

function modelGroups(count: number): ModelDirectoryState['groups'] {
  const group = state().groups[0]!
  return [{ ...group, models: [
    ...group.models,
    ...Array.from({ length: Math.max(0, count - 1) }, (_, index) => ({
      id: `model-${index + 2}`, name: `Model ${index + 2}`,
    })),
  ].slice(0, count) }]
}

const scrollIntoView = vi.fn()
beforeEach(() => {
  scrollIntoView.mockClear()
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, writable: true, value: scrollIntoView })
  onTestFinished(() => {
    if (descriptor === undefined) Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    else Object.defineProperty(Element.prototype, 'scrollIntoView', descriptor)
  })
})

afterEach(cleanup)

describe('ModelSelect label slot', () => {
  it('distinguishes identical model names and ids by provider across all placements and restores labels on unload', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const sessionId = brandString<SessionId>('model-label')
    await runtime.sessions.add({ id: sessionId })
    const session = runtime.sessions.retainFor(runtime.ctx, sessionId)
    const groups = ['trusted', 'external'].map(id => ({
      id, name: `${id} gateway`, models: [{ id: 'same-model', name: 'Same model' }],
    }))
    const directory = createSnapshotStore(state({ groups, current: { provider: 'trusted', model: 'same-model' } }))
    const select = vi.fn(async (selection: ModelSelection) => {
      directory.update((snapshot) => { snapshot.current = selection })
      return { ok: true as const, value: undefined }
    })
    await runtime.root.declare({
      'conversation.input.model.label': { kind: 'single', scope: 'session', inline: true },
      'conversation.input.model.options': { kind: 'list', scope: 'session' },
    }, ({ renderSlot, SessionProvider }) => <SessionProvider session={session}>
      <ModelSelect {...responsiveHooks()} locked={false} available directory={directory} load={vi.fn()}
        resolveText={resolveText} select={select} t={t} renderSlot={renderSlot} />
    </SessionProvider>)
    runtime.renderRoot()
    const trigger = screen.getByRole('button', { name: '选择模型，当前 Same model' })
    expect(trigger.textContent).toBe('Same model')
    const plugin = await runtime.mount({ inject: ['slots'], apply(ctx) {
      ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
        name: 'conversation.input.model.label',
      }, ({ provider, model, placement, selected }) => <span
        data-testid={`${placement}-${provider.id}`}
        data-selected={selected}
        title={provider.name}
      >{provider.id}: {model.name}</span>))
    } })
    expect(screen.getByTestId('trigger-trusted').textContent).toBe('trusted: Same model')
    expect(screen.getByTestId('trigger-trusted').title).toBe('trusted gateway')
    expect(trigger.querySelector('div')).toBeNull()
    fireEvent.click(trigger)
    expect(screen.getByTestId('menu-trusted').textContent).toBe('trusted: Same model')
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    expect(screen.getByTestId('option-trusted').getAttribute('data-selected')).toBe('true')
    expect(screen.getByTestId('option-external').getAttribute('data-selected')).toBe('false')
    const external = screen.getByRole('menuitemradio', { name: 'external: Same model' })
    expect(external.querySelector('[data-provider-id="external"][data-model-id="same-model"]')).toBeTruthy()
    expect(external.querySelector('div')).toBeNull()
    fireEvent.keyDown(screen.getByRole('menuitemradio', { name: 'trusted: Same model' }), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(external)
    fireEvent.keyDown(external, { key: 'Tab' })
    await waitFor(() => { expect(screen.getByTestId('trigger-external')).toBeTruthy() })
    expect(select).toHaveBeenCalledWith({ provider: 'external', model: 'same-model' })
    await waitFor(() => { expect(document.activeElement).toBe(trigger) })
    await act(async () => { await plugin.dispose() })
    expect(runtime.slots.entries('conversation.input.model.label')).toHaveLength(0)
    expect(trigger.textContent).toBe('Same model')
    expect(trigger.querySelector('[data-provider-id="external"][data-model-id="same-model"]')).toBeTruthy()
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    expect(screen.getAllByRole('menuitemradio').map(row => row.textContent)).toEqual(['Same model', 'Same model'])
  })

  it('does not decorate loading or missing selections with a stale provider', () => {
    const directory = createSnapshotStore(state({ groups: [], status: 'loading' }))
    const renderSlot = vi.fn(() => null)
    render(<ModelSelect {...responsiveHooks()} locked={false} available directory={directory} load={vi.fn()}
      resolveText={resolveText} select={vi.fn()} t={t} renderSlot={renderSlot} />)
    expect(renderSlot).not.toHaveBeenCalled()
    expect(document.querySelector('[data-provider-id]')).toBeNull()
    act(() => { directory.set(state({ groups: [] })) })
    expect(screen.getByRole('button', { name: '请选择模型' })).toBeTruthy()
    expect(renderSlot).not.toHaveBeenCalled()
  })
})

describe('ModelSelect catalog badges', () => {
  const BADGE = { text: { en: 'New', zh: '新' }, tone: 'info' } as const
  const badged = () => state({
    current: { provider: 'deepseek-official', model: 'deepseek-flash' },
    groups: [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', badge: BADGE },
        { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
      ],
    }],
  })
  const chinese: ComponentProps<typeof ModelSelect>['resolveText'] = text => typeof text === 'string' ? text : text.zh ?? text.en

  it('places the badge before the trigger name and after names in the menus', () => {
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={createSnapshotStore(badged())}
      load={vi.fn()} resolveText={chinese} select={vi.fn()} t={t} />)
    const trigger = screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4.1-Flash' })
    expect(trigger.textContent).toBe('新 DeepSeek-V4.1-Flash')
    expect(screen.getByText('新').getAttribute('data-tone')).toBe('info')
    fireEvent.click(trigger)
    const current = screen.getByRole('menuitem', { name: /^模型/ })
    expect(current.textContent).toContain('DeepSeek-V4.1-Flash 新')
    fireEvent.click(current)
    expect(screen.getAllByRole('menuitemradio').map(row => row.textContent)).toEqual(['DeepSeek-V4.1-Flash 新', 'DeepSeek-V4-Pro'])
  })

  it('hands the badge to a label contribution, which replaces the default rendering', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const sessionId = brandString<SessionId>('model-badge')
    await runtime.sessions.add({ id: sessionId })
    const session = runtime.sessions.retainFor(runtime.ctx, sessionId)
    await runtime.root.declare({
      'conversation.input.model.label': { kind: 'single', scope: 'session', inline: true },
    }, ({ renderSlot, SessionProvider }) => <SessionProvider session={session}>
      <ModelSelect locked={false} available directory={createSnapshotStore(badged())} load={vi.fn()} resolveText={chinese}
        select={vi.fn()} t={t} renderSlot={renderSlot} {...responsiveHooks()} />
    </SessionProvider>)
    runtime.renderRoot()
    await runtime.mount({ inject: ['slots'], apply(ctx) {
      ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
        name: 'conversation.input.model.label',
      }, ({ model }) => <span>{model.name} [{model.badge?.tone ?? 'none'}]</span>))
    } })
    expect(screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4.1-Flash' }).textContent).toBe('DeepSeek-V4.1-Flash [info]')
    expect(screen.queryByText('新')).toBeNull()
  })
})

describe('ModelSelect reasoning effort', () => {
  const route = { provider: 'myarthub-chat', model: 'minimax-m3.1-flash@cn-low' }
  const switches = {
    efforts: [{ id: 'enabled', name: 'Enable thinking' }, { id: 'disabled', name: 'Disable thinking' }],
  }
  const astra = { provider: 'myarthub-responses', model: 'gpt-6.3-astra@sale' }
  const power = {
    efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'persistent'].map(id => ({ id, name: id })),
  }

  function effortRow(value: string, label = zh['menu.effort']) {
    const row = screen.getByRole('menuitem', { name: name => name.startsWith(label) })
    expect(within(row).getByText(value)).toBeTruthy()
    return row
  }

  function mountRoute(current: ModelSelection, metadata?: ModelReasoning, translate = t, team = false) {
    const snapshot = (levels?: ModelReasoning) => state({
      current,
      groups: [{
        id: current.provider,
        name: 'Provider',
        models: [{ id: current.model, name: current.model, ...levels === undefined ? {} : { reasoning: levels } }],
      }],
    })
    const directory = createSnapshotStore(snapshot(metadata))
    const select = vi.fn(async (selection: ModelSelection) => {
      directory.update((draft) => { draft.current = selection })
      return { ok: true as const, value: undefined }
    })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available
      directory={directory} load={vi.fn()} resolveText={resolveText} select={select} t={translate} team={team} />)
    const refresh = (levels?: ModelReasoning | null) => {
      act(() => {
        if (levels === null) directory.set(state({ current: null, groups: [], status: 'loading', routable: null }))
        else directory.set(snapshot(levels))
      })
    }
    return { trigger: screen.getByRole('button'), select, refresh, directory }
  }

  it('shows the full route, only the ordinary steps and an opt-in switch in the Prism root', async () => {
    const { trigger, select } = mountRoute(astra, { ...power, defaultEffort: 'persistent' })
    expect(trigger.textContent).toBe(astra.model)
    for (const selected of [false, true]) {
      fireEvent.click(trigger)
      expect(screen.getByRole('menuitem', { name: /gpt-6\.3-astra@sale/ }).textContent).toBe(astra.model)
      const scale = screen.getByRole('group', { name: '思考强度', description: selected ? '高' : '由模型决定' })
      const { slider, pointer } = track()
      expect(within(scale).queryByRole('menuitemradio')).toBeNull()
      expect(slider.querySelectorAll('[title]')).toHaveLength(5)
      expect(within(slider).getByTitle('Max')).toBeTruthy()
      expect(screen.queryByText(zh['effort.quota'])).toBeNull()
      expect(screen.getByRole('switch', { name: '持续模式', checked: false }).title).toBe('持续模式 · 最长 24 小时')
      expect(screen.queryByRole('menuitem', { name: /思考强度/ })).toBeNull()
      if (selected) fireEvent.click(screen.getByRole('menuitem', { name: zh['effort.reset'] }))
      else {
        fireEvent.pointerDown(slider, { ...pointer, clientX: 170 })
        fireEvent.pointerUp(slider, { ...pointer, clientX: 170 })
      }
      await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    }
    expect(select.mock.calls).toEqual([[{ ...astra, reasoningEffort: 'high' }], [astra]])
    expect(trigger.textContent).toBe(astra.model)
    fireEvent.click(trigger)
    expect(screen.getByText('由模型决定')).toBeTruthy()
  })

  function track() {
    const slider = screen.getByRole('slider', { name: '思考强度' })
    // jsdom has no layout or native pointer capture. Five ticks land at 50, 110, 170, 230 and 290.
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(50, 0, 240, 36))
    const mode = screen.queryByRole('switch')
    if (mode) vi.spyOn(mode, 'getBoundingClientRect').mockReturnValue(new DOMRect(314, 2, 32, 32))
    const capture = vi.fn()
    Object.defineProperty(slider, 'setPointerCapture', { value: capture })
    const pointer = { pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0, clientY: 18 }
    return { slider, pointer, capture }
  }

  const withUltra = {
    efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'].map(id => ({ id, name: id })),
  }

  function holdClock() {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    return (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
  }

  it('tracks the finger between stops, then snaps back without clearing the starting effort', () => {
    const { trigger, select } = mountRoute({ ...astra, reasoningEffort: 'medium' }, power)
    fireEvent.click(trigger)
    const { slider, pointer } = track()
    const thumb = () => slider.querySelector<HTMLElement>('[data-thumb]')!.style.left
    fireEvent.pointerDown(slider, { ...pointer, clientX: 110 })
    for (const [clientX, position] of [[122, '30%'], [134, '35%']] as const) {
      fireEvent.pointerMove(slider, { ...pointer, clientX })
      expect(slider.getAttribute('aria-valuetext')).toBe('中')
      expect(thumb()).toBe(position)
    }
    fireEvent.pointerUp(slider, { ...pointer, clientX: 134 })
    expect(thumb()).toBe('25%')
    expect(select).not.toHaveBeenCalled()
  })

  it.each(['mouse', 'touch', 'pen'])('follows %s outside the card by X even when native capture is unavailable', async pointerType => {
    const { trigger, select } = mountRoute({ ...astra, reasoningEffort: 'medium' }, withUltra)
    fireEvent.click(trigger)
    const { slider, pointer, capture } = track()
    capture.mockImplementation(() => { throw new DOMException('Capture unavailable') })
    const params = { ...pointer, pointerType }
    fireEvent.pointerDown(slider, { ...params, clientX: 98 })
    fireEvent.pointerMove(document.body, { ...params, clientX: 285, clientY: -380 })
    expect(slider.getAttribute('aria-valuetext')).toBe('Ultra')
    expect(slider.querySelector('[data-thumb]')?.hasAttribute('data-ultra')).toBe(false)
    fireEvent.pointerMove(document.body, { ...params, clientX: 52, clientY: 450 })
    expect(slider.getAttribute('aria-valuetext')).toBe('轻度')
    fireEvent.pointerMove(document.body, { ...params, clientX: 243, clientY: -270 })
    fireEvent.pointerUp(document.body, { ...params, clientX: 243, clientY: -310 })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(select.mock.calls).toEqual([[{ ...astra, reasoningEffort: 'max' }]])
  })

  it('charges past the right edge, can slide back, and only activates infinity after a full hold', async () => {
    const advance = holdClock()
    const { trigger, select } = mountRoute({ ...astra, reasoningEffort: 'ultra' }, withUltra)
    fireEvent.click(trigger)
    const { slider, pointer } = track()
    const dock = { ...pointer, clientX: 380, clientY: -154 }
    const move = (clientX: number) => fireEvent.pointerMove(document.body, { ...dock, clientX })
    fireEvent.pointerDown(slider, { ...pointer, clientX: 290 })
    move(325)
    advance(350)
    move(450)
    advance(350)
    expect(slider.closest('[data-persistent]')).not.toBeNull()
    move(287)
    expect(slider.closest('[data-persistent]')).toBeNull()
    expect(slider.getAttribute('aria-valuetext')).toBe('Ultra')
    move(460)
    advance(699)
    expect(slider.getAttribute('aria-valuetext')).toBe('Ultra')
    advance(1)
    expect(slider.getAttribute('aria-valuetext')).toBe('Persistent')
    expect(select).not.toHaveBeenCalled()
    vi.useRealTimers()
    fireEvent.pointerUp(document.body, dock)
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(select.mock.calls).toEqual([[{ ...astra, reasoningEffort: 'persistent' }]])
  })

  it('abandons an armed gesture after the window blurs and ignores late releases', () => {
    const advance = holdClock()
    const { trigger, select } = mountRoute({ ...astra, reasoningEffort: 'medium' }, withUltra)
    fireEvent.click(trigger)
    const { slider, pointer } = track()
    const dock = { ...pointer, clientX: 340, clientY: 600 }
    fireEvent.pointerDown(slider, { ...pointer, clientX: 98 })
    fireEvent.pointerMove(document.body, dock)
    advance(780)
    expect(slider.closest('[data-persistent]')).not.toBeNull()
    fireEvent(window, new Event('blur'))
    fireEvent.pointerUp(document.body, dock)
    expect(slider.closest('[data-dragging]')).toBeNull()
    expect(slider.getAttribute('aria-valuetext')).toBe('中')
    expect(select).not.toHaveBeenCalled()
  })

  it('lets a direct switch settle before closing, and never dismisses a new gesture', async () => {
    const advance = holdClock()
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    onTestFinished(() => { vi.unstubAllGlobals() })
    const { trigger, select } = mountRoute({ ...astra, reasoningEffort: 'ultra' }, withUltra)
    fireEvent.click(trigger)
    const { slider, pointer } = track()
    await act(async () => { fireEvent.click(screen.getByRole('switch')) })
    expect(select.mock.calls).toEqual([[{ ...astra, reasoningEffort: 'persistent' }]])
    advance(120)
    expect(slider.closest('[data-persistent]')).not.toBeNull()
    fireEvent.pointerDown(slider, { ...pointer, clientX: 290 })
    advance(160)
    expect(screen.getByRole('slider', { value: { text: 'Ultra' } })).toBe(slider)
    await act(async () => { fireEvent.pointerUp(slider, { ...pointer, clientX: 290 }) })
    expect(select).toHaveBeenCalledTimes(2)
    advance(280)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('keeps Ultra distinct from the switch even in the connecting gap and on the way back', async () => {
    const advance = holdClock()
    const { trigger, select } = mountRoute(astra, withUltra)
    fireEvent.click(trigger)
    const { slider, pointer } = track()
    const mode = screen.getByRole('switch')
    expect(slider.getAttribute('aria-valuemax')).toBe('6')
    const model = screen.getByRole('menuitem', { name: /gpt-6\.3-astra@sale/ })
    const expectPrompt = (text: string) => {
      const prompt = screen.getByRole('status')
      expect(prompt.textContent).toBe(text)
      expect(model.compareDocumentPosition(prompt)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
      expect(prompt.compareDocumentPosition(slider)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    }
    const move = (x: number) => fireEvent.pointerMove(slider, { ...pointer, clientX: x })
    fireEvent.pointerDown(slider, { ...pointer, clientX: 50 })
    move(242)
    expect(screen.getByRole('heading', { name: 'Max' })).toBeTruthy()
    expect(screen.queryByText(zh['effort.quota'])).toBeNull()
    move(290)
    expectPrompt('使用额度消耗更快')
    expect(slider.querySelector('[data-ultra]')).not.toBeNull()
    move(309)
    expect(slider.getAttribute('aria-valuetext')).toBe('Ultra')
    expect(mode.closest('[data-persistent]')).toBeNull()
    move(315)
    advance(1000)
    expect(screen.getByRole('heading', { name: 'Ultra' })).toBeTruthy()
    expect(screen.queryByText(zh['effort.hold'])).toBeNull()
    move(330)
    expect(screen.getByRole('heading', { name: 'Persistent' })).toBeTruthy()
    expectPrompt('继续按住即可启用')
    expect(mode.closest('[data-persistent]')).toBeNull()
    advance(700)
    expect(mode.closest('[data-persistent]')).not.toBeNull()
    expect(mode.getAttribute('aria-checked')).toBe('false')
    expect(screen.queryByText(zh['effort.quota'])).toBeNull()
    expect(screen.queryByText(zh['effort.hold'])).toBeNull()
    move(290)
    expect(mode.closest('[data-persistent]')).toBeNull()
    expect(screen.getByText(zh['effort.quota'])).toBeTruthy()
    expect(select).not.toHaveBeenCalled()
    vi.useRealTimers()
    fireEvent.pointerUp(slider, { ...pointer, clientX: 308 })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(select.mock.calls).toEqual([[{ ...astra, reasoningEffort: 'ultra' }]])
  })

  it('drags to infinity and back from the switch, committing only at each release', async () => {
    const advance = holdClock()
    const { trigger, select } = mountRoute({ ...astra, reasoningEffort: 'max' }, withUltra)
    fireEvent.click(trigger)
    const { slider, pointer } = track()
    const mode = screen.getByRole('switch')
    fireEvent.pointerDown(slider, { ...pointer, clientX: 242 })
    fireEvent.pointerMove(slider, { ...pointer, clientX: 290 })
    fireEvent.pointerMove(slider, { ...pointer, clientX: 330 })
    advance(400)
    fireEvent.pointerMove(slider, { ...pointer, clientX: 332 })
    advance(299)
    expect(slider.getAttribute('aria-valuetext')).toBe('Ultra')
    expect(screen.getByText(zh['effort.hold'])).toBeTruthy()
    advance(1)
    expect(slider.getAttribute('aria-valuetext')).toBe('Persistent')
    expect(mode.getAttribute('aria-checked')).toBe('false')
    expect(select).not.toHaveBeenCalled()
    vi.useRealTimers()
    fireEvent.pointerUp(slider, { ...pointer, clientX: 330 })
    fireEvent.click(mode, { detail: 1 })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(select.mock.calls).toEqual([[{ ...astra, reasoningEffort: 'persistent' }]])
    fireEvent.click(trigger)
    const back = track()
    fireEvent.pointerDown(screen.getByRole('switch', { checked: true }), { ...pointer, clientX: 330 })
    expect(back.capture).toHaveBeenCalledWith(pointer.pointerId)
    fireEvent.pointerMove(back.slider, { ...pointer, clientX: 337 })
    expect(screen.queryByText(zh['effort.hold'])).toBeNull()
    expect(back.slider.getAttribute('aria-valuetext')).toBe('Persistent')
    fireEvent.pointerMove(back.slider, { ...pointer, clientX: 290 })
    fireEvent.pointerMove(back.slider, { ...pointer, clientX: 146 })
    expect(screen.getByRole('heading', { name: '高' })).toBeTruthy()
    expect(select).toHaveBeenCalledTimes(1)
    fireEvent.pointerUp(back.slider, { ...pointer, clientX: 146 })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(select.mock.calls[1]).toEqual([{ ...astra, reasoningEffort: 'high' }])
    expect(select).toHaveBeenCalledTimes(2)
  })

  it('taps the switch to toggle once and never falls back to Ultra on a missed release', async () => {
    const { trigger, select } = mountRoute(astra, withUltra)
    for (const checked of [false, true]) {
      fireEvent.click(trigger)
      const { slider, pointer } = track()
      const mode = screen.getByRole('switch', { checked })
      const tap = { ...pointer, pointerType: 'mouse', clientX: 330 }
      fireEvent.pointerDown(mode, tap)
      fireEvent.pointerUp(slider, { ...tap, clientY: 80 })
      expect(select).toHaveBeenCalledTimes(Number(checked))
      fireEvent.pointerDown(mode, tap)
      fireEvent.pointerUp(slider, tap)
      fireEvent.click(mode, { detail: 1 })
      await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    }
    expect(select.mock.calls).toEqual([[{ ...astra, reasoningEffort: 'persistent' }], [astra]])
  })

  it('requires one uninterrupted hold and never falls back to Ultra on an early release', () => {
    const advance = holdClock()
    const { trigger, select } = mountRoute({ ...astra, reasoningEffort: 'high' }, withUltra)
    fireEvent.click(trigger)
    const { slider, pointer } = track()
    const dock = { ...pointer, clientX: 330 }
    for (const duration of [0, 400, 700]) {
      fireEvent.pointerDown(slider, { ...pointer, clientX: 146 })
      fireEvent.pointerMove(slider, dock)
      advance(duration)
      fireEvent.pointerMove(slider, { ...pointer, clientX: 310 })
      expect(screen.getByRole('heading', { name: 'Ultra' })).toBeTruthy()
      fireEvent.pointerMove(slider, dock)
      advance(699)
      expect(screen.getByText(zh['effort.hold'])).toBeTruthy()
      fireEvent.pointerUp(slider, dock)
      advance(1000)
      expect(screen.getByRole('heading', { name: '高' })).toBeTruthy()
      expect(select).not.toHaveBeenCalled()
    }
  })

  it('drops the hold if the route withdraws persistent without changing any ordinary stops', () => {
    const advance = holdClock()
    const { trigger, select, refresh } = mountRoute(astra, withUltra)
    fireEvent.click(trigger)
    const { slider, pointer } = track()
    fireEvent.pointerDown(slider, { ...pointer, clientX: 290 })
    fireEvent.pointerMove(slider, { ...pointer, clientX: 330 })
    advance(500)
    expect(screen.getByText(zh['effort.hold'])).toBeTruthy()
    refresh({ efforts: withUltra.efforts.filter(level => level.id !== 'persistent') })
    advance(700)
    const next = track()
    fireEvent.pointerUp(next.slider, { ...pointer, clientX: 330 })
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.getByRole('heading', { name: '由模型决定' })).toBeTruthy()
    fireEvent.pointerDown(next.slider, { ...pointer, clientX: 290 })
    fireEvent.pointerMove(next.slider, { ...pointer, clientX: 330 })
    advance(1000)
    expect(screen.getByRole('heading', { name: 'Ultra' })).toBeTruthy()
    expect(select).not.toHaveBeenCalled()
  })

  it('cancels an infinity preview and ignores its later release or synthesized click', () => {
    const advance = holdClock()
    const { trigger, select } = mountRoute({ ...astra, reasoningEffort: 'ultra' }, withUltra)
    fireEvent.click(trigger)
    const { slider, pointer } = track()
    const mode = screen.getByRole('switch')
    for (const cancel of ['Escape', 'pointercancel', 'lostpointercapture']) {
      fireEvent.pointerDown(slider, { ...pointer, clientX: 290 })
      fireEvent.pointerMove(slider, { ...pointer, clientX: 330 })
      advance(cancel === 'Escape' ? 500 : 800)
      if (cancel === 'Escape') fireEvent.keyDown(slider, { key: 'Escape' })
      else if (cancel === 'pointercancel') fireEvent.pointerCancel(slider, pointer)
      else fireEvent.lostPointerCapture(slider, pointer)
      advance(1000)
      fireEvent.pointerUp(slider, { ...pointer, clientX: 330 })
      fireEvent.click(mode, { detail: 1 })
      expect(screen.getByRole('heading', { name: 'Ultra' })).toBeTruthy()
      expect(mode.getAttribute('aria-checked')).toBe('false')
      expect(select).not.toHaveBeenCalled()
    }
  })

  it('toggles the Prism panel with Ctrl+Shift+M, yielding to composition, modals and consumed input', () => {
    const { trigger, select } = mountRoute(astra, power)
    expect(trigger.title).toBe('选择推理强度  Ctrl+Shift+M')
    expect(trigger.getAttribute('aria-keyshortcuts')).toBe('Control+Shift+M')
    const chord = { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true }
    for (const extra of [{ repeat: true }, { isComposing: true }, { altKey: true }, { metaKey: true }, { shiftKey: false }]) {
      expect(fireEvent.keyDown(document, { ...chord, ...extra })).toBe(true)
    }
    trigger.addEventListener('keydown', event => { event.preventDefault() }, { once: true })
    fireEvent.keyDown(trigger, chord)
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    document.body.append(dialog)
    try { expect(fireEvent.keyDown(dialog, chord)).toBe(true) } finally { dialog.remove() }
    expect(screen.queryByRole('menu')).toBeNull()
    expect(fireEvent.keyDown(document, chord)).toBe(false)
    const slider = screen.getByRole('slider')
    fireEvent.keyDown(slider, { key: 'End' })
    expect(fireEvent.keyDown(slider, chord)).toBe(false)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(select).not.toHaveBeenCalled()
  })

  it('leaves Ctrl+Shift+M and the original trigger title alone outside Prism', () => {
    const { trigger } = mountRoute({ provider: 'other', model: 'model' }, power)
    expect(trigger.title).toBe('model · Default')
    expect(fireEvent.keyDown(trigger, { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true })).toBe(true)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('previews a captured drag locally and commits only the tick under the releasing finger', async () => {
    const { trigger, select, directory } = mountRoute(astra, power)
    fireEvent.click(trigger)
    const { slider, pointer, capture } = track()
    expect(slider.getAttribute('aria-valuetext')).toBe('由模型决定')
    expect(slider.getAttribute('aria-valuemax')).toBe('5')
    expect(slider.querySelector('[data-thumb]')).toBeNull()
    fireEvent.pointerDown(slider, { ...pointer, clientX: 50 })
    expect(capture).toHaveBeenCalledWith(7)
    expect(document.activeElement).toBe(slider)
    for (const [clientX, label] of [[110, '中'], [230, '极高'], [550, 'Max'], [-10, '轻度']] as const) {
      fireEvent.pointerMove(slider, { ...pointer, clientX })
      expect(slider.getAttribute('aria-valuetext')).toBe(label)
      expect(screen.getByRole('group', { name: '思考强度', description: label })).toBeTruthy()
      expect(slider.querySelectorAll('[data-thumb]')).toHaveLength(1)
      expect(screen.queryByRole('menuitemradio', { checked: true })).toBeNull()
    }
    fireEvent.pointerUp(slider, { ...pointer, pointerId: 8, clientX: 300 })
    expect(select).not.toHaveBeenCalled()
    expect(directory.getSnapshot().current).toEqual(astra)
    fireEvent.pointerUp(slider, { ...pointer, clientX: 170 })
    fireEvent.click(slider)
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(select.mock.calls).toEqual([[{ ...astra, reasoningEffort: 'high' }]])
  })

  it.each(['Escape', 'pointercancel', 'lostpointercapture'])('discards a drag on %s even if a release follows', (reason) => {
    const { trigger, select } = mountRoute({ ...astra, reasoningEffort: 'medium' }, power)
    fireEvent.click(trigger)
    const { slider, pointer } = track()
    fireEvent.pointerDown(slider, { ...pointer, clientX: 110 })
    fireEvent.pointerMove(slider, { ...pointer, clientX: 290 })
    expect(slider.getAttribute('aria-valuetext')).toBe('Max')
    if (reason === 'Escape') fireEvent.keyDown(slider, { key: 'Escape' })
    else if (reason === 'pointercancel') fireEvent.pointerCancel(slider, pointer)
    else fireEvent.lostPointerCapture(slider, pointer)
    fireEvent.pointerUp(slider, { ...pointer, clientX: 290 })
    fireEvent.click(slider)
    expect(screen.getByRole('slider', { value: { now: 2, text: '中' } })).toBe(slider)
    expect(select).not.toHaveBeenCalled()
  })

  it('chooses and clears by tapping a tick, but does not clear by dragging away and back', async () => {
    const { trigger, select } = mountRoute(astra, power)
    for (const selected of [false, true]) {
      fireEvent.click(trigger)
      const { slider, pointer } = track()
      const mouse = { ...pointer, pointerType: 'mouse', clientX: 230 }
      if (selected) {
        fireEvent.pointerDown(slider, mouse)
        fireEvent.pointerMove(slider, { ...mouse, clientX: 50 })
        fireEvent.pointerUp(slider, mouse)
        expect(select).toHaveBeenCalledTimes(1)
      }
      fireEvent.pointerDown(slider, mouse)
      fireEvent.pointerUp(slider, mouse)
      await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    }
    expect(select.mock.calls).toEqual([[{ ...astra, reasoningEffort: 'xhigh' }], [astra]])
  })

  it('invalidates an in-progress drag if the directory reorders the stops or locks the menu', () => {
    const { trigger, select, refresh, directory } = mountRoute(astra, power)
    fireEvent.click(trigger)
    const { slider, pointer } = track()
    fireEvent.pointerDown(slider, { ...pointer, clientX: 110 })
    refresh({ efforts: [...power.efforts].reverse() })
    const updated = track()
    fireEvent.pointerUp(updated.slider, { ...pointer, clientX: 170 })
    expect(updated.slider.getAttribute('aria-valuetext')).toBe('由模型决定')
    fireEvent.pointerDown(updated.slider, { ...pointer, clientX: 110 })
    expect(updated.slider.getAttribute('aria-valuetext')).toBe('极高')
    act(() => { directory.update(draft => { draft.pending = { ...astra, reasoningEffort: 'persistent' } }) })
    expect(updated.slider.getAttribute('aria-disabled')).toBe('true')
    fireEvent.pointerUp(updated.slider, { ...pointer, clientX: 290 })
    expect(select).not.toHaveBeenCalled()
  })

  it('keeps Team visible when switching to persistent reasoning and clearing it', async () => {
    const { trigger, select } = mountRoute({ ...astra, reasoningEffort: 'high' }, power, t, true)
    expect(trigger.getAttribute('aria-label')).toContain(`${astra.model} · 高 · Team`)
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('switch', { name: '持续模式', checked: false }))
    await waitFor(() => { expect(trigger.getAttribute('aria-expanded')).toBe('false') })
    expect(trigger.getAttribute('aria-label')).toContain(`${astra.model} · 持续模式 · Team`)
    fireEvent.click(trigger)
    expect(screen.queryByRole('menuitemradio', { checked: true })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Persistent' })).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { checked: true, name: '持续模式' }))
    await waitFor(() => { expect(trigger.getAttribute('aria-expanded')).toBe('false') })
    expect(trigger.getAttribute('aria-label')).toContain(`${astra.model} · Team`)
    expect(select.mock.calls).toStrictEqual([[{ ...astra, reasoningEffort: 'persistent' }], [astra]])
  })

  it('moves between rows vertically and along the scale without committing until activation', async () => {
    const { trigger, select } = mountRoute({ ...astra, reasoningEffort: 'persistent' }, power)
    fireEvent.click(trigger)
    const model = screen.getByRole('menuitem', { name: /@sale/ })
    const slider = screen.getByRole('slider', { name: '思考强度' })
    const toggle = screen.getByRole('switch', { checked: true })
    const press = (key: string, target: HTMLElement) => {
      fireEvent.keyDown(document.activeElement!, { key })
      expect(document.activeElement).toBe(target)
    }
    press('ArrowDown', model)
    press('ArrowDown', slider)
    const preview = (key: string, label: string) => {
      press(key, slider)
      expect(slider.getAttribute('aria-valuetext')).toBe(label)
    }
    preview('ArrowRight', '轻度')
    preview('ArrowRight', '中')
    preview('End', 'Max')
    preview('ArrowRight', 'Max')
    preview('ArrowLeft', '极高')
    preview('Home', '轻度')
    preview('ArrowLeft', '轻度')
    press('ArrowDown', toggle)
    press('ArrowUp', slider)
    expect(slider.getAttribute('aria-valuetext')).toBe('Persistent')
    preview('End', 'Max')
    expect(select).not.toHaveBeenCalled()
    fireEvent.keyDown(slider, { key: 'Tab' })
    await waitFor(() => { expect(trigger.getAttribute('aria-expanded')).toBe('false') })
    expect(select.mock.calls).toStrictEqual([[{ ...astra, reasoningEffort: 'max' }]])
    fireEvent.click(trigger)
    expect(screen.getByRole('switch', { checked: false })).toBeTruthy()
    press('ArrowDown', screen.getByRole('menuitem', { name: /@sale/ }))
    press('ArrowDown', screen.getByRole('slider', { value: { text: 'Max' } }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => { expect(document.activeElement).toBe(trigger) })
    expect(select).toHaveBeenCalledTimes(1)
  })

  it('cancels keyboard previews and lets Tab leave an untouched slider without changing the effort', async () => {
    const { trigger, select } = mountRoute({ ...astra, reasoningEffort: 'high' }, power)
    fireEvent.click(trigger)
    const slider = screen.getByRole('slider')
    fireEvent.keyDown(trigger, { key: 'Tab' })
    expect(document.activeElement).toBe(slider)
    fireEvent.keyDown(slider, { key: 'Home' })
    expect(slider.getAttribute('aria-valuetext')).toBe('轻度')
    fireEvent.keyDown(slider, { key: 'Escape' })
    expect(slider.getAttribute('aria-valuetext')).toBe('高')
    fireEvent.keyDown(slider, { key: 'Tab' })
    expect(document.activeElement).toBe(screen.getByRole('switch'))
    expect(select).not.toHaveBeenCalled()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    fireEvent.keyDown(slider, { key: ' ' })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(select.mock.calls).toEqual([[astra]])
    fireEvent.click(trigger)
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'Tab' })
    expect(document.activeElement).toBe(screen.getByRole('switch'))
    expect(select).toHaveBeenCalledTimes(1)
  })

  it('offers one clearable label instead of a one-position slider', async () => {
    const level = { id: 'custom', name: 'Provider-specific extended reasoning' }
    const { trigger, select } = mountRoute(astra, { efforts: [level] })
    for (const checked of [false, true]) {
      fireEvent.click(trigger)
      expect(screen.queryByRole('slider')).toBeNull()
      fireEvent.keyDown(trigger, { key: 'ArrowUp' })
      if (checked) fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
      expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: level.name, checked }))
      fireEvent.click(document.activeElement!)
      await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    }
    expect(select.mock.calls).toEqual([[{ ...astra, reasoningEffort: 'custom' }], [astra]])
  })

  it('keeps a persistent-only route usable and recovers a withdrawn switch without auto-selecting', async () => {
    const current = { ...astra, reasoningEffort: 'persistent' }
    const { trigger, refresh, select } = mountRoute(current, { efforts: [{ id: 'persistent', name: 'Persistent' }] })
    fireEvent.click(trigger)
    expect(screen.queryByRole('slider')).toBeNull()
    expect(screen.queryByRole('menuitemradio')).toBeNull()
    expect(screen.queryByText(zh['effort.unavailable'])).toBeNull()
    fireEvent.keyDown(trigger, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(screen.getByRole('switch', { checked: true }))
    refresh({ efforts: [{ id: 'custom', name: 'Provider choice' }] })
    expect(screen.queryByRole('slider')).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: zh['effort.clearStale'] }))
    expect(select).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Provider choice', checked: false }))
    await waitFor(() => { expect(trigger.getAttribute('aria-expanded')).toBe('false') })
    expect(select.mock.calls).toEqual([[{ ...astra, reasoningEffort: 'custom' }]])
  })

  it('retains the exact route under a display name and returns from search to the Prism model button', async () => {
    const { trigger, directory, select } = mountRoute(astra, power)
    act(() => { directory.update(draft => {
      draft.groups = [{ id: astra.provider, name: 'Prism', models: [
        { id: astra.model, name: 'Astra', reasoning: power },
        ...modelGroups(4)[0]!.models.slice(1),
      ] }]
    }) })
    fireEvent.click(trigger)
    const model = screen.getByRole('menuitem', { name: /@sale/ })
    expect(within(model).getByText('Astra')).toBeTruthy()
    expect(within(model).getByText(astra.model)).toBeTruthy()
    fireEvent.click(model)
    const search = screen.getByRole('searchbox')
    expect(document.activeElement).toBe(search)
    fireEvent.change(search, { target: { value: '@sale' } })
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(1)
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /@sale/ }))
    expect(select).not.toHaveBeenCalled()
    fireEvent.click(document.activeElement!)
    const reopened = screen.getByRole('searchbox')
    fireEvent.change(reopened, { target: { value: 'Model 4' } })
    fireEvent.keyDown(reopened, { key: 'Enter' })
    await waitFor(() => { expect(trigger.getAttribute('aria-expanded')).toBe('false') })
    expect(select.mock.calls).toEqual([[{ provider: astra.provider, model: 'model-4' }]])
    fireEvent.click(trigger)
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it('keeps provider-owned persistent labels in the non-Prism effort pane', () => {
    const { trigger } = mountRoute({ provider: 'other', model: astra.model }, {
      efforts: [{ id: 'persistent', name: 'Provider mode' }],
    })
    fireEvent.click(trigger)
    expect(screen.queryByRole('switch')).toBeNull()
    fireEvent.click(effortRow('Default'))
    expect(screen.getByRole('menuitemradio', { name: 'Provider mode' })).toBeTruthy()
  })

  it.each([{ language: 'zh', copy: zh }, { language: 'en', copy: en }])(
    'localizes Prism switches in $language and submits the advertised ids', async ({ copy }) => {
      const { trigger, select } = mountRoute(route, { ...switches, defaultEffort: 'enabled' },
        key => key in copy ? copy[key as keyof typeof copy] : key)
      expect(trigger.textContent).toBe(route.model)
      fireEvent.click(trigger)
      expect(screen.getByText(copy['effort.modelDecides'])).toBeTruthy()
      expect(screen.queryByRole('switch')).toBeNull()
      fireEvent.keyDown(trigger, { key: 'ArrowUp' })
      const levels = screen.getAllByRole('menuitemradio')
      expect(levels.map(item => item.textContent)).toEqual([copy['effort.disabled'], copy['effort.enabled']])
      expect(levels.map(item => item.getAttribute('aria-checked'))).toEqual(['false', 'false'])
      expect(screen.queryByRole('slider')).toBeNull()
      expect(document.activeElement).toBe(levels[0])
      fireEvent.keyDown(levels[0]!, { key: 'ArrowRight' })
      expect(document.activeElement).toBe(levels[1])
      fireEvent.keyDown(levels[1]!, { key: 'Home' })
      fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
      await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
      expect(select).toHaveBeenLastCalledWith({ ...route, reasoningEffort: 'disabled' })
      expect(trigger.textContent).toBe(route.model + copy['effort.disabled'])
      fireEvent.click(trigger)
      expect(screen.getByRole('menuitemradio', { checked: true }).textContent).toBe(copy['effort.disabled'])
      fireEvent.click(screen.getByRole('menuitemradio', { name: copy['effort.enabled'] }))
      await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
      expect(select).toHaveBeenLastCalledWith({ ...route, reasoningEffort: 'enabled' })
      fireEvent.click(trigger)
      const selected = screen.getByRole('menuitemradio', { checked: true })
      expect(selected.textContent).toBe(copy['effort.enabled'])
      expect(selected.title).toBe(copy['effort.clear'])
      fireEvent.click(selected)
      await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
      expect(select).toHaveBeenLastCalledWith(route)
      expect(trigger.textContent).toBe(route.model)
    },
  )

  it.each([undefined, { efforts: [] }])('shows an unavailable hint without focusable Prism steps with metadata %j', (metadata) => {
    const { trigger, select } = mountRoute(route, metadata)
    expect(trigger.textContent).toBe(route.model)
    fireEvent.click(trigger)
    expect(screen.getByText('不可调节')).toBeTruthy()
    expect(screen.queryByRole('slider')).toBeNull()
    const model = screen.getByRole('menuitem', { name: /@cn-low/ })
    expect(screen.queryByRole('menuitemradio')).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByText(zh['empty.efforts'])).toBeNull()
    fireEvent.keyDown(trigger, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(model)
    fireEvent.keyDown(model, { key: 'Tab' })
    const checked = screen.getByRole('menuitemradio', { name: route.model })
    expect(document.activeElement).toBe(checked)
    fireEvent.keyDown(checked, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /@cn-low/ }))
    expect(select).not.toHaveBeenCalled()
  })

  it.each([undefined, { efforts: [] }])('clears a stale Prism effort even with no choices (%j)', async (metadata) => {
    const { trigger, select } = mountRoute({ ...route, reasoningEffort: 'low' }, metadata)
    expect(trigger.getAttribute('aria-label')).toContain('已失效')
    fireEvent.click(trigger)
    expect(within(screen.getByRole('menu')).getByText('已失效')).toBeTruthy()
    fireEvent.keyDown(trigger, { key: 'ArrowUp' })
    const clear = screen.getByRole('menuitem', { name: '清除失效的思考强度' })
    expect(document.activeElement).toBe(clear)
    expect(screen.queryByRole('menuitemradio')).toBeNull()
    expect(screen.queryByText(zh['empty.efforts'])).toBeNull()
    expect(select).not.toHaveBeenCalled()
    fireEvent.keyDown(clear, { key: 'Tab' })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(select.mock.calls).toStrictEqual([[route]])
    expect(trigger.textContent).toBe(route.model)
    fireEvent.click(trigger)
    expect(screen.getByText('不可调节')).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: zh['effort.clearStale'] })).toBeNull()
  })

  it('lets the user replace a removed Prism effort while the pane is open', async () => {
    const { trigger, select, refresh } = mountRoute({ ...route, reasoningEffort: 'high' }, reasoning)
    fireEvent.click(trigger)
    fireEvent.keyDown(trigger, { key: 'Tab' })
    expect(document.activeElement).toBe(screen.getByRole('slider', { value: { text: '高' } }))
    refresh(switches)
    expect(select).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: '清除失效的思考强度' }))
    const levels = screen.getAllByRole('menuitemradio')
    expect(levels.map(item => item.textContent)).toEqual(['关闭', '开启'])
    fireEvent.click(levels[1]!)
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(select.mock.calls).toStrictEqual([[{ ...route, reasoningEffort: 'enabled' }]])
  })

  it('submits the same Prism route without the stale effort when the model is reselected', async () => {
    const { trigger, select } = mountRoute({ ...route, reasoningEffort: 'low' }, switches)
    fireEvent.click(trigger)
    expect(within(screen.getByRole('menu')).getByText('已失效')).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: /@cn-low/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: route.model }))
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(select.mock.calls).toStrictEqual([[route]])
    fireEvent.click(trigger)
    expect(screen.getByText('由模型决定')).toBeTruthy()
  })

  it.each(['loading', 'error'] as const)('keeps the saved effort during catalog %s', (status) => {
    const current = { ...route, reasoningEffort: 'low' }
    const { trigger, select, directory } = mountRoute(current, switches)
    act(() => { directory.update((draft) => {
      draft.status = status
      draft.routable = null
      if (status === 'error') draft.error = 'catalog unavailable'
    }) })
    fireEvent.click(trigger)
    expect(screen.queryByText(zh['effort.stale'])).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: /@cn-low/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: route.model }))
    expect(select).not.toHaveBeenCalled()
    expect(directory.getSnapshot().current).toEqual(current)
  })

  it('preserves an unlisted effort when reselecting a non-Prism model', () => {
    const current = { provider: 'gateway', model: route.model, reasoningEffort: 'low' }
    const { trigger, select } = mountRoute(current, switches)
    fireEvent.click(trigger)
    expect(effortRow('low')).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: route.model }))
    expect(select).not.toHaveBeenCalled()
  })

  it('returns to the model row when a refresh removes the open Prism effort choices', () => {
    const { trigger, refresh, select } = mountRoute(route, switches)
    fireEvent.click(trigger)
    fireEvent.keyDown(trigger, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: '关闭' }))
    refresh({ efforts: [] })
    expect(screen.getByText('不可调节')).toBeTruthy()
    const model = screen.getByRole('menuitem', { name: /@cn-low/ })
    expect(document.activeElement).toBe(model)
    refresh(switches)
    fireEvent.keyDown(model, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: '关闭' }))
    expect(select).not.toHaveBeenCalled()
  })

  it('keeps the model picker accessible when a Host reset clears the Prism route and catalog', () => {
    const { trigger, refresh } = mountRoute(route, switches)
    fireEvent.click(trigger)
    fireEvent.keyDown(trigger, { key: 'ArrowUp' })
    refresh(null)
    expect(screen.getByText(zh['status.loading'])).toBeTruthy()
    expect(document.activeElement).toBe(trigger)
    refresh(switches)
    fireEvent.keyDown(trigger, { key: 'Tab' })
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: route.model }))
  })

  it('keeps provider labels and defaults outside Prism and hides the row without metadata', () => {
    const { trigger, refresh } = mountRoute({ provider: 'gateway', model: route.model }, switches)
    fireEvent.click(trigger)
    fireEvent.click(effortRow('Default'))
    const levels = screen.getAllByRole('menuitemradio')
    expect(levels.map(item => item.textContent)).toEqual(['Default', 'Enable thinking', 'Disable thinking'])
    fireEvent.keyDown(levels[0]!, { key: 'Escape' })
    refresh()
    expect(screen.queryByRole('menuitem', { name: /思考强度/ })).toBeNull()
  })

  it('keeps the compact Models icon when teamwork is enabled without an icon contribution', () => {
    render(<ModelSelect {...responsiveHooks()} renderSlot={(_name, _owner, options) => options?.fallback ?? null}
      locked={false} available directory={createSnapshotStore(state())} load={vi.fn()} resolveText={resolveText}
      select={vi.fn()} t={t} team />)
    const trigger = screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4-Flash · High · Team' })
    expect(trigger.querySelector('[data-icon="dsw-icon-data-outline-regular"]')?.getAttribute('width')).toBe('16')
    expect(trigger.textContent).toBe('DeepSeek-V4-FlashHigh')
  })

  it('shows the Team icon beside the effort while keeping the effort editable in the menu', async () => {
    const directory = createSnapshotStore(state())
    const select = vi.fn(async (selection: ModelSelection) => {
      directory.update((snapshot) => { snapshot.current = selection })
      return { ok: true as const, value: undefined }
    })
    const props = { ...responsiveHooks(), renderSlot: renderLabel, locked: false, available: true, directory,
      load: vi.fn(), resolveText, select, t }
    const view = render(<ModelSelect {...props} team />)
    const trigger = screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4-Flash · High · Team' })
    expect(trigger.title).toBe('DeepSeek-V4-Flash · High · Team')
    expect(trigger.textContent).toBe('DeepSeek-V4-FlashHigh')
    expect(trigger.querySelectorAll('[data-icon="dsw-icon-agents-outline-regular"]')).toHaveLength(2)
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /思考强度\s*High/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Max' }))
    await waitFor(() => { expect(trigger.getAttribute('aria-expanded')).toBe('false') })
    expect(trigger.textContent).toBe('DeepSeek-V4-FlashMax')
    expect(trigger.title).toBe('DeepSeek-V4-Flash · Max · Team')
    view.rerender(<ModelSelect {...props} team={false} />)
    expect(trigger.textContent).toBe('DeepSeek-V4-FlashMax')
    expect(trigger.title).toBe('DeepSeek-V4-Flash · Max')
    expect(select).toHaveBeenCalledExactlyOnceWith({
      provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max',
    })
  })

  it.each(['model', 'provider'])('keeps Team beside the fallback while the selected %s is absent and restores it when the catalog returns', (removed) => {
    const directory = createSnapshotStore(state())
    const props = { ...responsiveHooks(), renderSlot: renderLabel, locked: false, available: true, directory,
      load: vi.fn(), resolveText, select: vi.fn(), t }
    render(<ModelSelect {...props} team />)
    expect(screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4-Flash · High · Team' })).toBeTruthy()
    act(() => {
      directory.update((snapshot) => {
        snapshot.groups = removed === 'provider' ? [] : snapshot.groups.map(group => ({ ...group, models: [] }))
        snapshot.routable = false
      })
    })
    const fallback = screen.getByRole('button', { name: '请选择模型 · Team' })
    expect(fallback.textContent).toBe('请选择模型')
    expect(fallback.title).toBe('请选择模型 · Team')
    expect(fallback.querySelector('[data-icon="dsw-icon-agents-outline-regular"]')).not.toBeNull()
    act(() => { directory.set(state()) })
    expect(screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4-Flash · High · Team' })).toBeTruthy()
  })

  it('shows Team beside the fallback only after the model directory finishes loading', () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state({ current: null, groups: [], status: 'loading' }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory}
      load={vi.fn()} resolveText={resolveText} select={vi.fn()} t={t} team />)
    const loading = screen.getByRole('button', { name: '正在加载模型…' })
    expect(loading.textContent).toBe('正在加载模型…')
    act(() => { directory.set(state({ current: null, groups: [], routable: false })) })
    const fallback = screen.getByRole('button', { name: '请选择模型 · Team' })
    expect(fallback.textContent).toBe('请选择模型')
  })

  it('renders effort names without descriptions and submits the effort as part of the session selection', async () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state())
    const select = vi.fn(async (selection: ModelSelection) => {
      directory.set(state({ current: selection }))
      return { ok: true as const, value: undefined }
    })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={vi.fn()} resolveText={resolveText}
      select={select}
      t={t}
    />)

    const trigger = screen.getByRole('button', {
      name: '选择模型，当前 DeepSeek-V4-Flash，思考强度 High',
    })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /思考强度/ }))
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
      .toEqual(['Low', 'High', 'Max'])
    expect(screen.queryByText('Largest budget')).toBeNull()

    fireEvent.click(screen.getByRole('menuitemradio', { name: /Max/ }))
    await waitFor(() => {
      expect(select).toHaveBeenCalledWith({
        provider: 'deepseek-official',
        model: 'deepseek-v4-flash',
        reasoningEffort: 'max',
      })
      expect(trigger.getAttribute('aria-label')).toBe('选择模型，当前 DeepSeek-V4-Flash，思考强度 Max')
      expect(document.activeElement).toBe(trigger)
    })
  })

  it('offers provider default only when the adapter does not configure a model default', () => {
    const directory = createSnapshotStore(state({
      groups: [{
        id: 'provider',
        name: 'Provider',
        models: [{
          id: 'model',
          name: 'Model',
          reasoning: { efforts: [{ id: 'standard', name: 'Standard' }] },
        }],
      }],
      current: { provider: 'provider', model: 'model' },
    }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={vi.fn()} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)

    fireEvent.click(screen.getByRole('button', {
      name: '选择模型，当前 Model，思考强度 Default',
    }))
    fireEvent.click(screen.getByRole('menuitem', { name: /思考强度/ }))
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
      .toEqual(['Default', 'Standard'])
  })

  const withOff = (provider: string, defaultEffort: string): ModelDirectoryState['groups'] => [{
    id: provider,
    name: 'Provider',
    models: [{
      id: 'model',
      name: 'Model',
      reasoning: {
        efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
        defaultEffort,
      },
    }],
  }]

  it.each([
    { provider: 'deepseek-official', defaultEffort: 'high', rows: ['Low', 'High'] },
    { provider: 'deepseek-account', defaultEffort: 'high', rows: ['Low', 'High'] },
    { provider: 'deepseek-official', defaultEffort: 'off', rows: ['Off', 'Low', 'High'] },
    { provider: 'gateway', defaultEffort: 'high', rows: ['Off', 'Low', 'High'] },
  ])('lists $rows for $provider with the model default $defaultEffort', ({ provider, defaultEffort, rows }) => {
    const directory = createSnapshotStore(state({
      groups: withOff(provider, defaultEffort),
      current: { provider, model: 'model' },
    }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={vi.fn()} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)

    fireEvent.click(screen.getByRole('button', { name: /^选择模型/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /思考强度/ }))
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(rows)
  })

  it('names a saved off selection on a DeepSeek route without listing it', () => {
    const directory = createSnapshotStore(state({
      groups: withOff('deepseek-official', 'high'),
      current: { provider: 'deepseek-official', model: 'model', reasoningEffort: 'off' },
    }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={vi.fn()} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)

    fireEvent.click(screen.getByRole('button', { name: '选择模型，当前 Model，思考强度 Off' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /思考强度/ }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows.map(item => item.textContent)).toEqual(['Low', 'High'])
    expect(rows.map(item => item.getAttribute('aria-checked'))).toEqual(['false', 'false'])
  })

  it('opens model choices without exposing a saved route absent from the catalog', () => {
    const directory = createSnapshotStore(state({
      current: { provider: 'deepseek-official', model: 'removed-model' },
    }))
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={vi.fn()} resolveText={resolveText}
      select={select}
      t={t}
    />)

    const trigger = screen.getByRole('button', { name: '请选择模型' })
    expect(trigger.textContent).toBe('请选择模型')
    fireEvent.click(trigger)
    expect(screen.queryByRole('menuitem', { name: /思考强度/ })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: /模型/ })).toBeNull()
    expect(screen.queryByRole('menuitemradio', { name: 'removed-model' })).toBeNull()
    expect(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' })).toBeTruthy()
    expect(screen.queryByText('Fast catalog description')).toBeNull()
    expect(select).not.toHaveBeenCalled()
    expect(directory.getSnapshot().current).toEqual({ provider: 'deepseek-official', model: 'removed-model' })
    fireEvent.keyDown(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }), { key: 'Escape' })
    expect(screen.queryByRole('group', { name: '模型与思考强度' })).toBeNull()
  })

  it.each(['model', 'provider'])('hides the saved id and effort when the selected %s disappears', (removed) => {
    const directory = createSnapshotStore(state({ retainedEffort: 'High' }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
      resolveText={resolveText} select={vi.fn()} t={t} />)
    expect(screen.getByRole('button', { name: /选择模型，当前/ }).textContent).toContain('DeepSeek-V4-Flash')
    act(() => { directory.update((snapshot) => {
      snapshot.groups = removed === 'provider' ? [] : snapshot.groups.map(group => ({ ...group, models: [] }))
      snapshot.routable = false
    }) })
    const trigger = screen.getByRole('button', { name: '请选择模型' })
    expect(trigger.textContent).toBe('请选择模型')
    expect(directory.getSnapshot().current).toEqual(state().current)
    fireEvent.click(trigger)
    expect(screen.getByRole('status').textContent).toBe(zh['empty.models'])
    fireEvent.keyDown(trigger, { key: 'Tab', shiftKey: true })
    expect(screen.queryByRole('group', { name: '模型与思考强度' })).toBeNull()
  })

  it.each([null, state().current])('shows loading until the catalog and Session projection are both ready (%j)', async (current) => {
    const directory = createSnapshotStore<ModelDirectoryState>(state({
      current,
      routable: null,
      groups: [],
      status: 'loading',
    }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={vi.fn()} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)

    expect(screen.getByRole('button', { name: '正在加载模型…' }).textContent)
      .toContain('正在加载模型…')
    directory.set(state())
    await waitFor(() => {
      expect(screen.getByRole('button', {
        name: '选择模型，当前 DeepSeek-V4-Flash，思考强度 High',
      })).toBeTruthy()
    })
  })

  it.each([false, true])('announces rejected selections with ownership guidance only for held writers (%s)', async (sessionInUse) => {
    const groups = [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash', reasoning },
        { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
      ],
    }]
    const directory = createSnapshotStore<ModelDirectoryState>(state({ groups }))
    const select = vi.fn(async () => {
      const error = sessionInUse
        ? new RemoteError('session/writer-held', 'writer held', { sessionId: brandString<SessionId>('owned') })
        : new RemoteError('session/model-unavailable', 'session already contains images', { provider: 'deepseek-official', model: 'deepseek-v4-pro' })
      directory.set(state({ groups, status: 'error', error: 'unrelated catalog refresh' }))
      return { ok: false as const, error }
    })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={vi.fn()} resolveText={resolveText}
      select={select}
      t={t}
    />)

    const trigger = screen.getByRole('button', { name: /选择模型|当前/ })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    const rejected = screen.getByRole('menuitemradio', { name: /DeepSeek-V4-Pro/ })
    fireEvent.mouseMove(rejected)
    fireEvent.click(rejected)
    const toast = await screen.findByRole('alert')
    expect(document.activeElement).toBe(trigger)
    expect(toast.textContent).toBe(sessionInUse
      ? zh['error.sessionInUse']
      : '模型操作失败：session/model-unavailable: session already contains images')
    // The selection failure does not render the in-menu load strip (no Retry).
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    fireEvent.keyDown(trigger, { key: 'Tab' })
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }))
  })

  it('spins on the trigger and the chosen model row until the selection settles, across pane changes', async () => {
    const groups = [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash', reasoning },
        { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
      ],
    }]
    const directory = createSnapshotStore<ModelDirectoryState>(state({ groups }))
    let settle!: () => void
    const select = vi.fn((selection: ModelSelection) => {
      directory.set(state({ groups, status: 'selecting', pending: selection }))
      return new Promise<{ ok: true; value: undefined }>((resolve) => {
        settle = () => {
          directory.set(state({ groups, current: selection }))
          resolve({ ok: true, value: undefined })
        }
      })
    })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
      resolveText={resolveText} select={select} t={t} />)
    const spinners = () => document.querySelectorAll('[data-state="ongoing"]')

    const trigger = screen.getByRole('button', { name: /选择模型|当前/ })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /DeepSeek-V4-Pro/ }))
    expect(spinners()).toHaveLength(2)
    expect(screen.getByRole('menuitemradio', { name: /DeepSeek-V4-Pro/ }).querySelector('[data-state="ongoing"]')).not.toBeNull()
    expect(trigger.querySelector('[data-state="ongoing"]')).not.toBeNull()
    expect(trigger.getAttribute('aria-busy')).toBe('true')

    // Leaving the pane unmounts the row; the trigger keeps the feedback.
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(screen.queryByRole('menuitemradio')).toBeNull()
    expect(spinners()).toHaveLength(1)
    expect(trigger.querySelector('[data-state="ongoing"]')).not.toBeNull()

    await act(async () => { settle() })
    expect(spinners()).toHaveLength(0)
    expect(trigger.getAttribute('aria-busy')).toBe('false')
  })

  it('spins on the chosen effort row only', () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state())
    const select = vi.fn((selection: ModelSelection) => {
      directory.set(state({ status: 'selecting', pending: selection }))
      return new Promise<undefined>(() => {})
    })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
      resolveText={resolveText} select={select} t={t} />)

    fireEvent.click(screen.getByRole('button', { name: /选择模型|当前/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /思考强度/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Max/ }))
    expect(screen.getAllByRole('menuitemradio')
      .filter(row => row.querySelector('[data-state="ongoing"]') !== null)
      .map(row => row.textContent)).toEqual(['Max'])
  })

  it('anchors the body portal with CSS and closes only on truly-outside mousedown', () => {
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    onTestFinished(() => { measure.mockRestore() })
    const { container } = render(<ModelSelect {...responsiveHooks({ portal: Portal })} renderSlot={renderLabel}
      locked={false}
      available
      directory={createSnapshotStore(state())}
      load={vi.fn()} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    const menu = screen.getByRole('menu')
    // Outside the composer subtree — column overflow clips cannot crop it.
    expect(container.contains(menu)).toBe(false)
    expect(document.body.contains(menu)).toBe(true)
    const anchor = trigger.style.getPropertyValue('--dsh-model-anchor')
    expect(anchor).toMatch(/^--dsh-model-/)
    expect(menu.style.getPropertyValue('--dsh-model-anchor')).toBe(anchor)
    expect(menu.style.left).toBe('')
    expect(menu.style.top).toBe('')
    expect(measure).not.toHaveBeenCalled()
    // Interactions inside the trigger subtree or the portaled card stay open;
    // presses on the card keep focus where it is.
    expect(fireEvent.mouseDown(menu)).toBe(false)
    expect(fireEvent.mouseDown(trigger)).toBe(false)
    fireEvent.blur(trigger, { relatedTarget: menu })
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('renders no Agent-bound control for an addressed subagent session', () => {
    const load = vi.fn()
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available={false}
      directory={createSnapshotStore(state())}
      load={load} resolveText={resolveText}
      select={vi.fn().mockResolvedValue(undefined)}
      t={t}
    />)

    expect(screen.queryByRole('button')).toBeNull()
    expect(load).not.toHaveBeenCalled()
  })
})

describe('ModelSelect keyboard walk', () => {
  function mountOpen() {
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={createSnapshotStore(state())}
      load={vi.fn()} resolveText={resolveText}
      select={select}
      t={t}
    />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    return select
  }

  it.each([1, 5])(
    'retains menu keyboard focus on a mobile device with %i models without automatically focusing search',
    async (modelCount) => {
      const select = vi.fn()
      render(<ModelSelect {...responsiveHooks({ mobile: true })} renderSlot={renderLabel} locked={false} available
        directory={createSnapshotStore(state({ groups: modelGroups(modelCount) }))}
        load={vi.fn()} resolveText={resolveText} select={select} t={t}
      />)
      const trigger = screen.getByRole('button', { name: /选择模型/ })
      fireEvent.click(trigger)
      expect(document.activeElement).toBe(trigger)

      const modelCell = screen.getByRole('menuitem', { name: /^模型/ })
      const effortCell = screen.getByRole('menuitem', { name: /思考强度/ })
      fireEvent.keyDown(trigger, { key: 'ArrowDown' })
      fireEvent.keyDown(modelCell, { key: 'ArrowDown' })
      expect(document.activeElement).toBe(effortCell)
      fireEvent.keyDown(effortCell, { key: 'Tab' })
      const high = screen.getByRole('menuitemradio', { name: 'High' })
      const max = screen.getByRole('menuitemradio', { name: /Max/ })
      expect(document.activeElement).toBe(high)
      fireEvent.keyDown(high, { key: 'ArrowDown' })
      expect(document.activeElement).toBe(max)
      fireEvent.keyDown(max, { key: 'Escape' })

      const restoredEffortCell = screen.getByRole('menuitem', { name: /思考强度/ })
      expect(document.activeElement).toBe(restoredEffortCell)
      fireEvent.keyDown(restoredEffortCell, { key: 'ArrowUp' })
      const restoredModelCell = screen.getByRole('menuitem', { name: /^模型/ })
      expect(document.activeElement).toBe(restoredModelCell)
      fireEvent.keyDown(restoredModelCell, { key: 'Tab' })
      const model = screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' })
      expect(document.activeElement).toBe(model)
      if (modelCount > 4) {
        const search = screen.getByRole('searchbox')
        expect(document.activeElement).not.toBe(search)
        fireEvent.keyDown(model, { key: 'ArrowDown' })
        expect(document.activeElement).toBe(search)
      } else {
        expect(screen.queryByRole('searchbox')).toBeNull()
      }
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /^模型/ }))
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(screen.queryByRole('menu')).toBeNull()
      await waitFor(() => { expect(document.activeElement).toBe(trigger) })
      expect(select).not.toHaveBeenCalled()
    },
  )

  it.each(['model', 'effort'])('prevents button mousedown defaults in the %s pane without selecting it', (pane) => {
    const select = mountOpen()
    const cell = screen.getByRole('menuitem', { name: pane === 'model' ? /^模型/ : /思考强度/ })
    expect(fireEvent.mouseDown(cell.firstElementChild!)).toBe(false)
    fireEvent.click(cell)
    const rows = screen.getAllByRole('menuitemradio')
    const focused = document.activeElement
    expect(fireEvent.mouseDown(rows[0]!.firstElementChild!)).toBe(false)
    fireEvent.mouseUp(screen.getByRole('menu'))
    expect(select).not.toHaveBeenCalled()
    fireEvent.keyDown(focused!, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: pane === 'model' ? /^模型/ : /思考强度/ }))
  })

  it('keeps focus and the card open when non-focusable model pane content is pressed', () => {
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available
      directory={createSnapshotStore(state({ groups: modelGroups(5) }))}
      load={vi.fn()} resolveText={resolveText} select={vi.fn()} t={t}
    />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    const search = screen.getByRole('searchbox')
    const heading = document.querySelector<HTMLElement>('[data-menu-group-heading]')!
    // false = preventDefault ran, so the browser keeps focus where it was.
    expect(fireEvent.mouseDown(heading)).toBe(false)
    expect(fireEvent.mouseDown(screen.getAllByRole('menu')[0]!)).toBe(false)
    // Text inputs keep their default so the caret can still be placed.
    expect(fireEvent.mouseDown(search)).toBe(true)
    expect(screen.getAllByRole('menu').length).toBeGreaterThan(0)
  })

  it('keeps presses and search acceptance working on a page of another window', () => {
    // A script-isolated plugin runs in its own window while its menu belongs to the page.
    const frame = document.createElement('iframe')
    document.body.append(frame)
    onTestFinished(() => { frame.remove() })
    const page = frame.contentDocument!
    expect(page.defaultView!.Element).not.toBe(Element)
    // jsdom implements no scrolling; the page's elements need the same stub as this window's.
    Object.defineProperty(page.defaultView!.Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect {...responsiveHooks({ portal: createDocumentPortal(page) })} renderSlot={renderLabel} locked={false} available
      directory={createSnapshotStore(state({ groups: modelGroups(5) }))}
      load={vi.fn()} resolveText={resolveText} select={select} t={t}
    />, { container: page.body.appendChild(page.createElement('div')) })
    const view = within(page.body)
    fireEvent.click(view.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(view.getByRole('menuitem', { name: /^模型/ }))
    // false = preventDefault ran, so the browser keeps focus where it was.
    expect(fireEvent.mouseDown(page.querySelector<HTMLElement>('[data-menu-group-heading]')!)).toBe(false)
    const search = view.getByRole('searchbox')
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(select).toHaveBeenCalledWith({ provider: 'deepseek-official', model: 'model-2' })
  })

  it('↑↓ walk the rows of the shown pane, wrapping, and stay open', () => {
    mountOpen()
    // The trigger holds focus while the menu opens: the first forward step
    // enters at the first cell instead of skipping it. false = preventDefault ran.
    const cells = screen.getAllByRole('menuitem')
    expect(fireEvent.keyDown(cells[0]!, { key: 'ArrowDown' })).toBe(false)
    expect(document.activeElement).toBe(cells[0])

    fireEvent.click(screen.getByRole('menuitem', { name: /思考强度/ }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows.map(row => row.textContent)).toEqual(['Low', 'High', 'Max'])
    // The pane opens on its checked row, so walking starts from High.
    fireEvent.keyDown(rows[1]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[2])
    fireEvent.keyDown(rows[2]!, { key: 'ArrowDown' }) // wraps to the top
    expect(document.activeElement).toBe(rows[0])
    fireEvent.keyDown(rows[0]!, { key: 'ArrowUp' }) // wraps to the bottom
    expect(document.activeElement).toBe(rows[2])
    expect(screen.getByRole('menu')).toBeTruthy()
  })

  it('Tab settles the focused row like Enter and closes the menu', async () => {
    const select = mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /思考强度/ }))
    const rows = screen.getAllByRole('menuitemradio')
    fireEvent.keyDown(rows[1]!, { key: 'ArrowDown' }) // High → Max
    expect(fireEvent.keyDown(rows[2]!, { key: 'Tab' })).toBe(false)
    expect(select).toHaveBeenCalledWith({
      provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max',
    })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
  })

  it('Shift+Tab leaves a drilled pane and then closes, like Escape', () => {
    mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /思考强度/ }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(fireEvent.keyDown(rows[0]!, { key: 'Tab', shiftKey: true })).toBe(false)
    // Back on the drilled cell, then closed on the second press.
    const cells = screen.getAllByRole('menuitem')
    expect(document.activeElement).toBe(cells[1])
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.keyDown(cells[1]!, { key: 'Tab', shiftKey: true })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('Tab with the keyboard still on the trigger enters the menu at the value in use', () => {
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={createSnapshotStore(state())}
      load={vi.fn()} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    expect(fireEvent.keyDown(trigger, { key: 'Tab' })).toBe(false)
    // The root pane's first cell carries the current selection.
    const cells = screen.getAllByRole('menuitem')
    expect(document.activeElement).toBe(cells[0])
    expect(screen.getByRole('menu')).toBeTruthy()
  })

  it('a backward step from outside the list enters at the last row, and a closed menu leaves Tab native', () => {
    mountOpen()
    const [modelRow, effortRow] = screen.getAllByRole('menuitem')
    expect(fireEvent.keyDown(modelRow!, { key: 'ArrowUp' })).toBe(false)
    expect(document.activeElement).toBe(effortRow)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(fireEvent.keyDown(trigger, { key: 'Tab' })).toBe(true)
  })

  it('hands a drilled pane the focus its unmounted cell left behind, on the value in use', () => {
    mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /思考强度/ }))
    const rows = screen.getAllByRole('menuitemradio')
    // The fixture's model defaults to the High effort: the checked row is where
    // the keyboard lands, not the top of the list.
    expect(rows[1]!.getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(rows[1])
    // The walk continues from there.
    fireEvent.keyDown(rows[1]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[2])
  })

  it('keeps the card navigable when a pane has no rows, and leaves a retry its Tab', () => {
    const load = vi.fn()
    const directory = createSnapshotStore<ModelDirectoryState>(state({
      groups: [], failures: [], status: 'error', error: 'catalog down',
    }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={load} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    const retry = screen.getByRole('button', { name: '重试' })
    expect(fireEvent.mouseDown(retry)).toBe(false)
    fireEvent.click(retry)
    expect(load).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('group', { name: '模型与思考强度' })).toBeTruthy()
    retry.focus()
    // A control that is not a row keeps the browser's traversal.
    expect(fireEvent.keyDown(retry, { key: 'Tab' })).toBe(true)
    fireEvent.keyDown(retry, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: '模型与思考强度' })).toBeNull()
  })

  it('focuses the checked model in a small catalog', () => {
    mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows[0]!.getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(document.activeElement).toBe(rows[0])
  })

  it('Escape returns to the root pane with the keyboard on the cell that drilled in', () => {
    mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /思考强度/ }))
    const rows = screen.getAllByRole('menuitemradio')
    fireEvent.keyDown(rows[0]!, { key: 'Escape' })
    // The root pane is back with its two cells.
    const cells = screen.getAllByRole('menuitem')
    // Back on the drilled cell, so the next keystroke still reaches the menu.
    expect(document.activeElement).toBe(cells[1])
    expect(screen.getByRole('menu')).toBeTruthy()
    // A second Escape closes back to the trigger.
    fireEvent.keyDown(cells[1]!, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('Escape from the model list lands back on the model cell', () => {
    mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    fireEvent.keyDown(screen.getAllByRole('menuitemradio')[0]!, { key: 'Escape' })
    const cells = screen.getAllByRole('menuitem')
    expect(document.activeElement).toBe(cells[0])
  })

  it('focuses the first row when no model is checked in a small catalog', () => {
    // The session runs a model the catalog no longer lists: no row is checked.
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={createSnapshotStore(state({ current: { provider: 'gone', model: 'gone' } }))}
      load={vi.fn()} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows.every(row => row.getAttribute('aria-checked') === 'false')).toBe(true)
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(document.activeElement).toBe(rows[0])
  })
})

describe('ModelSelect catalog size', () => {
  it.each([0, 1, 4, 5])('shows search only above four models (%i models)', (count) => {
    const groups = modelGroups(count)
    const current = { provider: 'deepseek-official', model: count > 1 ? 'model-2' : 'deepseek-v4-flash' }
    render(<ModelSelect renderSlot={renderLabel} locked={false} available directory={createSnapshotStore(state({ groups, current }))}
      load={vi.fn()} resolveText={resolveText} select={vi.fn()} t={t} {...responsiveHooks()} />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    if (count > 0) fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    const rows = screen.queryAllByRole('menuitemradio')
    expect(rows).toHaveLength(count)
    if (count > 4) {
      const search = screen.getByRole('searchbox')
      expect(search).toBeInstanceOf(HTMLInputElement)
      expect(document.activeElement).toBe(search)
      expect(search.getAttribute('aria-activedescendant')).toBe(rows[1]!.id)
      expect(rows.every(row => row.tabIndex === -1)).toBe(true)
    } else {
      expect(screen.queryByRole('searchbox')).toBeNull()
      expect(document.activeElement).toBe(count === 0 ? trigger : rows[count > 1 ? 1 : 0])
      expect(rows.every(row => row.tabIndex === 0)).toBe(true)
    }
    if (count === 0) expect(screen.getByRole('status').textContent).toBe(zh['empty.models'])
  })

  it.each([0, 1, 4, 5])('opens an unselected %i-model catalog on search or its first row', (count) => {
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available
      directory={createSnapshotStore(state({ groups: modelGroups(count), current: null }))}
      load={vi.fn()} resolveText={resolveText} select={vi.fn()} t={t} />)
    const trigger = screen.getByRole('button', { name: '请选择模型' })
    fireEvent.click(trigger)
    const rows = screen.queryAllByRole('menuitemradio')
    expect(rows).toHaveLength(count)
    expect(rows.every(row => row.getAttribute('aria-checked') === 'false')).toBe(true)
    expect(document.activeElement).toBe(count > 4 ? screen.getByRole('searchbox') : rows[0] ?? trigger)
    if (count <= 4) expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it.each([true, false])('clears search and restores focus across 5 → 4 → 5 models (checked: %s)', (checked) => {
    const current = { provider: 'deepseek-official', model: checked ? 'model-3' : 'removed' }
    const directory = createSnapshotStore(state({ groups: modelGroups(5), current }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
      resolveText={resolveText} select={vi.fn()} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    if (checked) fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'Model 5' } })
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(1)
    expect(screen.getByRole('searchbox')).toBe(search)
    expect(document.activeElement).toBe(search)

    act(() => { directory.set(state({ groups: modelGroups(4), current })) })
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.queryByRole('button', { name: '清除搜索' })).toBeNull()
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows).toHaveLength(4)
    expect(document.activeElement).toBe(rows[checked ? 2 : 0])

    act(() => { directory.set(state({ groups: modelGroups(5), current })) })
    const restored = screen.getByRole('searchbox')
    expect(restored.getAttribute('value')).toBe('')
    expect(document.activeElement).toBe(restored)
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(5)
    expect(restored.getAttribute('aria-activedescendant'))
      .toBe(screen.getAllByRole('menuitemradio')[checked ? 2 : 0]!.id)
  })

  it('moves actual row focus with arrows, leaves Enter native, and selects with Tab in a small catalog', async () => {
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available
      directory={createSnapshotStore(state({ groups: modelGroups(4), current: { provider: 'deepseek-official', model: 'model-2' } }))}
      load={vi.fn()} resolveText={resolveText} select={select} t={t} />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(document.activeElement).toBe(rows[1])
    expect(fireEvent.keyDown(rows[1]!, { key: 'ArrowDown' })).toBe(false)
    expect(document.activeElement).toBe(rows[2])
    fireEvent.keyDown(rows[2]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[3])
    fireEvent.keyDown(rows[3]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[0])
    fireEvent.keyDown(rows[0]!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(rows[3])
    fireEvent.keyDown(rows[3]!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(rows[2])
    expect(rows[2]!.hasAttribute('data-highlighted')).toBe(true)
    expect(fireEvent.keyDown(rows[2]!, { key: 'Enter' })).toBe(true)
    expect(fireEvent.keyDown(rows[2]!, { key: 'ArrowLeft' })).toBe(true)
    expect(document.activeElement).toBe(rows[2])
    expect(select).not.toHaveBeenCalled()
    expect(fireEvent.keyDown(rows[2]!, { key: 'Tab' })).toBe(false)
    expect(select).toHaveBeenCalledWith({ provider: 'deepseek-official', model: 'model-3' })
    await waitFor(() => { expect(document.activeElement).toBe(trigger) })
    expect(screen.queryByRole('group', { name: '模型与思考强度' })).toBeNull()
    expect(trigger.hasAttribute('data-selection-focus')).toBe(true)
  })

  it('keeps Tab selection available after hovering a small-catalog row', async () => {
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect renderSlot={renderLabel} locked={false} available directory={createSnapshotStore(state({ groups: modelGroups(4) }))}
      load={vi.fn()} resolveText={resolveText} select={select} t={t} {...responsiveHooks()} />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    const row = screen.getByRole('menuitemradio', { name: 'Model 3' })
    fireEvent.mouseMove(row)
    expect(document.activeElement).toBe(row)
    expect(row.hasAttribute('data-highlighted')).toBe(true)
    expect(fireEvent.keyDown(row, { key: 'Tab' })).toBe(false)
    expect(select).toHaveBeenCalledWith({ provider: 'deepseek-official', model: 'model-3' })
    await waitFor(() => { expect(screen.queryByRole('group', { name: '模型与思考强度' })).toBeNull() })
  })

  it.each(['Escape', 'Tab'])('leaves a small model pane with %s and returns to its root cell', (key) => {
    const select = vi.fn()
    render(<ModelSelect renderSlot={renderLabel} locked={false} available directory={createSnapshotStore(state({ groups: modelGroups(4) }))}
      load={vi.fn()} resolveText={resolveText} select={select} t={t} {...responsiveHooks()} />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    const row = screen.getAllByRole('menuitemradio')[0]!
    expect(fireEvent.keyDown(row, { key, shiftKey: key === 'Tab' })).toBe(false)
    const cell = screen.getByRole('menuitem', { name: /^模型/ })
    expect(document.activeElement).toBe(cell)
    expect(select).not.toHaveBeenCalled()
    fireEvent.keyDown(cell, { key, shiftKey: key === 'Tab' })
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('ModelSelect search', () => {
  it('clears search when reopening an unselected large catalog', () => {
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available
      directory={createSnapshotStore(state({ groups: modelGroups(5), current: null }))}
      load={vi.fn()} resolveText={resolveText} select={vi.fn()} t={t} />)
    const trigger = screen.getByRole('button', { name: '请选择模型' })
    fireEvent.click(trigger)
    const search = screen.getByRole('searchbox')
    expect(document.activeElement).toBe(search)
    fireEvent.change(search, { target: { value: 'zzzz' } })
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: '模型与思考强度' })).toBeNull()
    fireEvent.click(trigger)
    expect(screen.getByRole('searchbox').getAttribute('value')).toBe('')
    expect(document.activeElement).toBe(screen.getByRole('searchbox'))
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(5)
  })

  it('hides empty provider headings and announces an empty catalog', () => {
    const directory = createSnapshotStore(state({ groups: [
      ...state().groups, { id: 'empty', name: 'Empty Provider', models: [] },
    ] }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
      resolveText={resolveText} select={vi.fn()} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    expect(screen.queryByRole('group', { name: 'Empty Provider' })).toBeNull()
    act(() => { directory.set(state({ groups: [] })) })
    expect(screen.getByRole('status').textContent).toBe(zh['empty.models'])
    expect(screen.getByRole('status').closest('[role="menu"]')).toBeNull()
  })

  it.each(['Enter', 'Tab'])('returns focus silently after %s accepts the current model, without suppressing later focus', async (key) => {
    const select = vi.fn()
    render(<>
      <button type="button">Outside</button>
      <ModelSelect renderSlot={renderLabel} locked={false} available directory={createSnapshotStore(state({ groups: modelGroups(5) }))}
        load={vi.fn()} resolveText={resolveText} select={select} t={t} {...responsiveHooks()} />
    </>)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    fireEvent.keyDown(screen.getByRole('searchbox'), { key })
    await waitFor(() => { expect(document.activeElement).toBe(trigger) })
    expect(trigger.hasAttribute('data-selection-focus')).toBe(true)
    expect(select).not.toHaveBeenCalled()
    act(() => { screen.getByRole('button', { name: 'Outside' }).focus() })
    expect(trigger.hasAttribute('data-selection-focus')).toBe(false)
    act(() => { trigger.focus() })
    expect(trigger.hasAttribute('data-selection-focus')).toBe(false)
  })

  it.each(['Enter', 'Tab'])('keeps typing focus while arrows wrap across groups and %s accepts the highlight', async (key) => {
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    const directory = createSnapshotStore(state({
      current: { provider: 'deepseek-official', model: 'beta' },
      groups: [
        { id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }] },
        { id: 'other', name: 'Other', models: [
          { id: 'delta', name: 'Delta' }, { id: 'epsilon', name: 'Epsilon' }, { id: 'gamma', name: 'Gamma' },
        ] },
      ],
    }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
      resolveText={resolveText} select={select} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    const search = screen.getByRole('searchbox')
    expect(search).toBeInstanceOf(HTMLInputElement)
    const [alpha, beta, delta, epsilon, gamma] = screen.getAllByRole('menuitemradio')
    expect(search.getAttribute('aria-activedescendant')).toBe(beta!.id)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search.getAttribute('aria-activedescendant')).toBe(delta!.id)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search.getAttribute('aria-activedescendant')).toBe(epsilon!.id)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search.getAttribute('aria-activedescendant')).toBe(gamma!.id)
    expect(document.activeElement).toBe(search)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search.getAttribute('aria-activedescendant')).toBe(alpha!.id)
    fireEvent.keyDown(search, { key: 'ArrowUp' })
    expect(search.getAttribute('aria-activedescendant')).toBe(gamma!.id)
    expect(gamma!.hasAttribute('data-highlighted')).toBe(true)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    expect(scrollIntoView.mock.instances.at(-1)).toBe(gamma)
    expect(fireEvent.keyDown(search, { key: 'ArrowLeft' })).toBe(true)
    expect(fireEvent.keyDown(search, { key: 'ArrowRight' })).toBe(true)
    fireEvent.keyDown(search, { key: 'ArrowDown', isComposing: true })
    expect(search.getAttribute('aria-activedescendant')).toBe(gamma!.id)
    fireEvent.change(search, { target: { value: 'alp' } })
    expect(search.getAttribute('aria-activedescendant')).toBe(screen.getByRole('menuitemradio', { name: 'Alpha' }).id)
    fireEvent.change(search, { target: { value: 'zzzz' } })
    expect(search.hasAttribute('aria-activedescendant')).toBe(false)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(select).not.toHaveBeenCalled()
    expect(fireEvent.keyDown(search, { key: 'Tab' })).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
    const restored = screen.getAllByRole('menuitemradio')
    expect(search.getAttribute('aria-activedescendant')).toBe(restored[0]!.id)
    fireEvent.mouseMove(restored[4]!)
    expect(search.getAttribute('aria-activedescendant')).toBe(restored[4]!.id)
    expect(document.activeElement).toBe(search)
    fireEvent.keyDown(search, { key })
    expect(select).toHaveBeenCalledWith({ provider: 'other', model: 'gamma' })
    await waitFor(() => { expect(screen.queryByRole('group', { name: '模型与思考强度' })).toBeNull() })
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    await waitFor(() => { expect(document.activeElement).toBe(trigger) })
    expect(trigger.hasAttribute('data-selection-focus')).toBe(true)
  })

  it('filters model names fuzzily, hides empty groups, clears on reopening, and selects a result', async () => {
    const directory = createSnapshotStore(state({ groups: [
      ...modelGroups(4),
      { id: 'other', name: 'Other', models: [{ id: 'gemini', name: 'Gemini Flash' }] },
    ] }))
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
      resolveText={resolveText} select={select} t={t} />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    const search = screen.getByRole('searchbox')
    expect(document.activeElement).toBe(search)
    expect(search.closest('[role="menu"]')).toBeNull()
    expect(fireEvent.keyDown(search, { key: 'ArrowDown', isComposing: true })).toBe(true)
    expect(document.activeElement).toBe(search)
    fireEvent.change(search, { target: { value: '  GMFL  ' } })
    expect(screen.getAllByRole('menuitemradio').map(row => row.textContent)).toEqual(['Gemini Flash'])
    expect(screen.getByRole('searchbox')).toBe(search)
    expect(document.activeElement).toBe(search)
    expect(screen.queryByRole('group', { name: 'DeepSeek' })).toBeNull()
    expect(trigger.textContent).toContain('DeepSeek-V4-Flash')
    fireEvent.change(search, { target: { value: 'zzzz' } })
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('没有匹配的模型。')
    expect(status.closest('[role="menu"]')).toBeNull()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(fireEvent.keyDown(search, { key: 'ArrowDown' })).toBe(false)
    expect(document.activeElement).toBe(search)
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
    expect(search.getAttribute('value')).toBe('')
    expect(document.activeElement).toBe(search)
    expect(screen.queryByRole('button', { name: '清除搜索' })).toBeNull()
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(5)
    fireEvent.change(search, { target: { value: 'gmfl' } })
    fireEvent.keyDown(search, { key: 'Escape' })
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    expect(screen.getByRole('searchbox').getAttribute('value')).toBe('')
    const reopened = screen.getByRole('searchbox')
    fireEvent.change(reopened, { target: { value: 'gmfl' } })
    const row = screen.getByRole('menuitemradio', { name: 'Gemini Flash' })
    expect(screen.getByRole('menu', { name: '模型' }).contains(row)).toBe(true)
    fireEvent.keyDown(reopened, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(reopened)
    expect(reopened.getAttribute('aria-activedescendant')).toBe(row.id)
    fireEvent.keyDown(reopened, { key: 'Tab' })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(select).toHaveBeenCalledWith({ provider: 'other', model: 'gemini' })
  })
})

it('hides the inherited effort until a listed model is selected', async () => {
  const directory = createSnapshotStore<ModelDirectoryState>(state({ current: null, routable: false, retainedEffort: 'High' }))
  render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
    resolveText={resolveText} select={vi.fn()} t={t} />)
  const trigger = screen.getByRole('button', { name: '请选择模型' })
  expect(trigger.hasAttribute('disabled')).toBe(false)
  await expect(`${trigger.textContent}\n`).toMatchFileSnapshot('./expected/unselected-model.txt')
  expect(trigger.textContent).not.toContain('High')
  fireEvent.click(trigger)
  expect(screen.queryByRole('menuitem', { name: /模型/ })).toBeNull()
  expect(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' })).toBeTruthy()
  expect(screen.queryByRole('searchbox')).toBeNull()
  const row = screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' })
  expect(document.activeElement).toBe(row)
  fireEvent.keyDown(row, { key: 'Escape' })
  expect(screen.queryByRole('group', { name: '模型与思考强度' })).toBeNull()
  fireEvent.click(trigger)
  expect(screen.queryByRole('searchbox')).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }))
})


it('places account and official models before third-party models', async () => {
  const groups = ['custom', 'deepseek-official', 'deepseek-account', 'another'].map(id => ({
    id, name: id, models: [1, 2].map(index => ({ id: `${id}-${index}`, name: `${id}-${index}` })),
  }))
  const directory = createSnapshotStore<ModelDirectoryState>(state({ current: null, groups }))
  render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
    resolveText={resolveText} select={vi.fn()} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: '请选择模型' }))
  const names = screen.getAllByRole('menuitemradio').map(row => row.textContent)
  expect(names).toEqual([
    'deepseek-account-1', 'deepseek-account-2', 'deepseek-official-1', 'deepseek-official-2',
    'custom-1', 'custom-2', 'another-1', 'another-2',
  ])
  expect(groups.map(group => group.id)).toEqual(['custom', 'deepseek-official', 'deepseek-account', 'another'])
  await expect(`${names.join('\n')}\n`).toMatchFileSnapshot('./expected/account-first.txt')
})

it.each([en, zh])('localizes the account group while preserving external names', (copy) => {
  const groups = ['deepseek-account', 'custom'].map(id => ({
    id, name: id === 'deepseek-account' ? 'DeepSeek Account' : 'My Gateway',
    models: [{ id: 'model', name: 'Model' }],
  }))
  render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available
    directory={createSnapshotStore(state({ current: null, groups }))}
    load={vi.fn()} resolveText={resolveText} select={vi.fn()} t={key => key in copy ? copy[key as keyof typeof copy] : key} />)
  fireEvent.click(screen.getByRole('button', { name: copy['trigger.selectAria'] }))
  expect(screen.getByRole('group', { name: copy['provider.account'] })).toBeTruthy()
  expect(screen.getByRole('group', { name: 'My Gateway' })).toBeTruthy()
})

it('restores the account model name after login without changing the saved route', () => {
  const groups = [{ id: 'deepseek-account', name: 'DeepSeek Account', models: [
    { id: 'deepseek-flash', name: 'DeepSeek Flash', reasoning },
  ] }]
  const selected = { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'high' }
  const directory = createSnapshotStore(state({ current: selected, groups, retainedEffort: 'High' }))
  render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
    resolveText={resolveText} select={vi.fn()} t={t} />)
  expect(screen.getByRole('button', { name: /选择模型，当前/ }).textContent).toBe('DeepSeek FlashHigh')
  act(() => { directory.update((snapshot) => { snapshot.groups = []; snapshot.routable = false }) })
  expect(screen.getByRole('button', { name: '请选择模型' }).textContent).toBe('请选择模型')
  act(() => { directory.update((snapshot) => { snapshot.groups = groups; snapshot.routable = true }) })
  expect(screen.getByRole('button', { name: /选择模型，当前/ }).textContent).toBe('DeepSeek FlashHigh')
  expect(directory.getSnapshot().current).toEqual(selected)
})


it('dismisses contributed options with focus on the trigger before opening another overlay', () => {
  const renderSlot = vi.fn((_name: string, _owner: object) => null)
  render(<ModelSelect {...responsiveHooks()} locked={false} available directory={createSnapshotStore(state())}
    load={vi.fn()} resolveText={resolveText} select={vi.fn()} t={t} renderSlot={renderSlot} />)
  const trigger = screen.getByRole('button', { name: /^选择模型/ })
  fireEvent.click(trigger)
  const options = renderSlot.mock.calls.find(call => call[0] === 'conversation.input.model.options')
  if (options?.[0] !== 'conversation.input.model.options') throw new Error('Missing model options')
  act(() => {
    screen.getAllByRole('menuitem')[0]!.focus()
    ;(options[1] as OwnerOf<'conversation.input.model.options'>).dismiss()
    expect(document.activeElement).toBe(trigger)
  })
  expect(screen.queryByRole('menu')).toBeNull()
})
