import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import WorkflowDesigner from '../src/WorkflowDesigner'
import WorkflowReplies from '../src/WorkflowReplies'
import Workflows from '../src/Workflows'
import { emptyWorkspace, type PageProps } from '../src/model'
import { newBranch, newFlow, newStep } from '../src/workflow-designer'

const me: PageProps['me'] = {
  id: 'administrator',
  name: 'Owner',
  email: 'owner@example.org',
  role: 'admin',
  quotaGB: 1,
  active: true,
  access: [],
}
const noop = () => {}
const page: PageProps = {
  data: { ...emptyWorkspace(), members: [me] },
  me,
  save: async () => true,
  refresh: async () => {},
  go: noop,
  notify: noop,
  section: 'Workflows',
  demo: true,
}

it('opens the delivery log directly from a workflow notification', () => {
  const html = renderToStaticMarkup(<Workflows {...page} describe={noop} openId="outbox" />)
  expect(html).toContain('aria-label="Workflow delivery log"')
  expect(html).not.toContain('aria-label="Workflow rules"')
})

it('renders both branch choices and identifies reply deadlines on a flow card', () => {
  const flow = newFlow()
  flow.name = 'Sales'
  Object.assign(flow.branches[0], { stageId: 'lost', excludeStage: true })
  flow.branches[0].steps.push({
    ...newStep(flow, 'email'),
    waitMinutes: 30,
    replyMode: 'on-reply',
    replyMemberId: me.id,
  })
  flow.branches.push({ ...newBranch('Fallback'), otherwise: true, steps: [newStep(flow, 'email')] })
  const html = renderToStaticMarkup(
    <WorkflowDesigner
      initial={flow}
      loadedIds={[]}
      page={page}
      readOnly={false}
      providerReady={() => true}
      optedOut={() => false}
      close={noop}
    />,
  )
  expect(html).toContain('Stage is not')
  expect(html).toContain('Otherwise')
  expect(html).toContain('Wait for reply')
  expect(html).toContain('30 min after trigger')
})

it('offers only active, routable inboxes for reply conditions', () => {
  const html = renderToStaticMarkup(
    <WorkflowReplies
      selection={{ replyMode: 'unless-reply', replyMemberId: me.id }}
      members={[
        me,
        { ...me, id: 'other', email: 'inactive@example.org', active: false },
        { ...me, id: 'manager', email: 'restricted@example.org', role: 'manager' },
      ]}
      onChange={noop}
    />,
  )
  expect(html).toContain('Stop on reply')
  expect(html).toContain(me.email)
  expect(html).not.toContain('inactive@example.org')
  expect(html).not.toContain('restricted@example.org')
})
