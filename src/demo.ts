import { emptyWorkspace, type Workspace, type Snapshot } from './model'
import { dayKey, sections } from './ui'

export function sample(): Snapshot {
  const date = (days: number, hour = 10, minutes = 0) => {
    const d = new Date()
    d.setDate(d.getDate() + days)
    d.setHours(hour, minutes, 0, 0)
    return d
  }
  const iso = (days: number, hour = 10, minutes = 0) => date(days, hour, minutes).toISOString()
  const due = (days: number) => dayKey(date(days))
  const data: Workspace = {
    ...emptyWorkspace(),
    company: 'Execution Associates',
    setupComplete: true,
    members: ['Alex Morgan', 'Jordan Lee', 'Riley Taylor', 'Kai Chen'].map((name, i) => ({
      id: i === 0 ? 'administrator' : 'm' + i,
      name,
      email: name.split(' ')[0].toLowerCase() + '@example.com',
      role: i === 0 ? 'admin' : 'member',
      active: true,
      quotaGB: 25,
      access: sections,
    })),
    contacts: [
      ['Maya Brooks', 'Northline Studio'],
      ['Julian Park', 'Meridian Labs'],
      ['Anika Shah', 'Forma Health'],
      ['Lou Reed', 'Westward'],
      ['Evan Garcia', 'Aster & Co.'],
      ['Nina Jensen', 'Haven House'],
      ['Amara Bell', 'Sora Design'],
      ['Kai Rivers', 'Tidal Ventures'],
      ['Ian Hayes', 'Evergreen'],
      ['Jen Webb', 'Lightwell'],
      ['Milo Stone', 'Arc Media'],
    ].map(([name, company], i) => ({
      id: 'c' + i,
      name,
      company,
      email: name.split(' ')[0].toLowerCase() + '@example.com',
      phone: '',
      emailConsent: i % 2 === 0,
      smsConsent: false,
      notes: '',
    })),
    pipelines: [{ id: 'p1', name: 'New business' }],
    stages: ['Discovery', 'Qualified', 'Proposal', 'Negotiation', 'Won', 'Lost'].map((name, i) => ({
      id: 's' + i,
      name,
      pipelineId: 'p1',
      color: ['#c5a263', '#9fa99a', '#829bb7', '#ab91b0', '#408567', '#bd7566'][i],
      outcome: i === 4 ? 'won' : i === 5 ? 'lost' : 'open',
    })),
    deals: [
      'Brand workshop',
      'Leadership retreat',
      'Annual conference',
      'Founders dinner',
      'Product launch',
      'Partner summit',
      'Studio showcase',
      'Investor gathering',
      'Design sprint',
      'Media partnership',
      'Campaign strategy',
    ].map((title, i) => ({
      id: 'd' + i,
      title,
      stageId: 's' + [0, 1, 2, 3, 4, 1, 2, 3, 0, 4, 1][i],
      contactId: 'c' + i,
      value: [12000, 18500, 32500, 10000, 24000, 22500, 8500, 14500, 9000, 18000, 6500][i],
      ownerId: i % 4 === 0 ? 'administrator' : 'm' + (i % 4),
      updatedAt: iso(-i),
      notes: '',
    })),
    projects: [
      {
        id: 'pr1',
        name: 'Aster product launch',
        dealId: 'd4',
        ownerId: 'administrator',
        description: 'Launch week production and media.',
        due: due(12),
      },
      {
        id: 'pr2',
        name: 'Lightwell partnership',
        dealId: 'd9',
        ownerId: 'm1',
        description: 'Plan the editorial calendar for the new partnership.',
        due: due(19),
      },
      {
        id: 'pr3',
        name: 'Studio operations',
        dealId: '',
        ownerId: 'administrator',
        description: 'Internal planning.',
        due: due(27),
      },
    ],
    tasks: [
      'Review the launch brief',
      'Confirm venue availability',
      'Send the sponsor deck',
      'Finalize the shot list',
      'Prep the team sync',
      'Review production budget',
      'Draft campaign copy',
      'Sign off on creative',
    ].map((title, i) => ({
      id: 't' + i,
      title,
      assigneeId: i < 5 ? 'administrator' : i % 4 === 0 ? 'administrator' : 'm' + (i % 4),
      projectId: 'pr' + ((i % 3) + 1),
      due: due([0, 0, 1, 2, 0, 4, 5, 8][i]),
      done: i === 4 || i === 7,
      milestone: i === 3,
      ...(i === 3 ? { dependsOn: ['t0'] } : {}),
      ...(i === 6
        ? { blocker: { ownerId: 'm1', reason: 'Confirm the final product names with the client' } }
        : {}),
    })),
    events: [
      'Team standup',
      'Meridian discovery call',
      'Production walkthrough',
      'Campaign review',
      'Studio check-in',
      'Summit planning',
    ].map((title, i) => {
      const day = [0, 0, 0, 1, 2, 4][i],
        hour = [9, 11, 14, 10, 13, 16][i]
      return {
        id: 'e' + i,
        title,
        start: iso(day, hour),
        end: iso(day, hour, i === 0 ? 30 : 60),
        memberId: 'administrator',
        shared: i !== 1,
        notes: '',
      }
    }),
    posts: [
      {
        id: 'po1',
        text: 'Behind the scenes at our latest studio workshop.',
        platform: 'LinkedIn',
        scheduledAt: iso(2),
        status: 'draft',
        fileId: '',
      },
    ],
    messages: [
      {
        id: 'sample-text',
        memberId: 'administrator',
        channel: 'sms',
        provider: 'twilio',
        from: '+1 213 555 0142',
        to: '+1 213 555 0125',
        subject: 'Text message',
        body: 'Hi Alex, 11 works for our call. Can you send me the venue address?',
        read: false,
        createdAt: iso(0, 9, 5),
        fileIds: [],
      },
      ...[
        'Venue details for the leadership retreat',
        'Updated event brief',
        'Next steps for our workshop',
      ].map((subject, i) => ({
        id: 'msg' + i,
        memberId: 'administrator',
        from: ['julian', 'anika', 'maya'][i] + '@example.com',
        to: 'alex@example.com',
        subject,
        body: [
          'The venue has confirmed our dates. Can we review the layout and guest count on our call?',
          'I added the latest attendee estimates to our brief. Let’s review the new timeline this week.',
          'Thanks for the conversation today. Could you send the workshop agenda before Friday?',
        ][i],
        read: i === 2,
        createdAt: iso(-i, 9, 20),
        fileIds: [],
      })),
    ],
    payments: [
      { id: 'pay1', dealId: 'd4', amount: 12000, status: 'paid', url: '', createdAt: iso(-2) },
      { id: 'pay2', dealId: 'd9', amount: 18000, status: 'paid', url: '', createdAt: iso(-7) },
    ],
    rules: [
      {
        id: 'w1',
        name: 'Confirm a deposit',
        trigger: 'payment.received',
        stageId: '',
        channel: 'email',
        provider: 'cloudflare',
        subject: 'Payment received',
        body: 'Hi {{contact.name}}, we received your payment. Thank you!',
        delayMinutes: 0,
        enabled: false,
      },
    ],
  }
  return { workspace: data, revision: 1, memberId: 'administrator' }
}
