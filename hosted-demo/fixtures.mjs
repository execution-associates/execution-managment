export const ownerEmail = 'demo.owner@harborlight.example'
const sections = [
  'Overview',
  'Pipeline',
  'Contacts',
  'Projects',
  'Inbox',
  'Calendar',
  'Social',
  'Files',
  'Workflows',
  'Payments',
  'Team',
  'Settings',
]
export function fictionalWorkspace(admin) {
  const day = 86400000
  const now = Date.now()
  const iso = (days, hour = 10) => {
    const d = new Date(now + days * day)
    d.setHours(hour, 0, 0, 0)
    return d.toISOString()
  }
  const dateOnly = (days) => iso(days).slice(0, 10)
  const team = [
    ['demo-owner', 'Demo Owner', ownerEmail, 'admin', sections],
    [
      'm-priya',
      'Priya Natarajan',
      'priya@harborlight.example',
      'manager',
      sections.filter((s) => !['Team', 'Settings'].includes(s)),
    ],
    [
      'm-marcus',
      'Marcus Webb',
      'marcus@harborlight.example',
      'member',
      ['Overview', 'Pipeline', 'Contacts', 'Projects', 'Inbox', 'Calendar'],
    ],
    [
      'm-sofia',
      'Sofia Alvarez',
      'sofia@harborlight.example',
      'member',
      ['Overview', 'Pipeline', 'Contacts', 'Inbox', 'Calendar', 'Social'],
    ],
    [
      'm-tomas',
      'Tomas Lindqvist',
      'tomas@harborlight.example',
      'member',
      ['Overview', 'Projects', 'Calendar', 'Files'],
    ],
    [
      'm-grace',
      'Grace Okafor',
      'grace@harborlight.example',
      'member',
      ['Overview', 'Contacts', 'Inbox', 'Payments'],
    ],
  ]
  const members = [
    { ...admin, name: 'Administrator (token)' },
    ...team.map(([id, name, email, role, access]) => ({
      id,
      name,
      email,
      role,
      access: [...access],
      quotaGB: 5,
      active: true,
    })),
  ]
  const people = [
    ['Avery Quinn', 'Bluecrest Logistics'],
    ['Noah Patel', 'Ferngrove Clinics'],
    ['Leah Hoffman', 'Copperline Media'],
    ['Diego Santos', 'Northwind Outdoor'],
    ['Hana Kim', 'Lumen Analytics'],
    ['Owen Gallagher', 'Stonebridge Law'],
    ['Zara Malik', 'Brightpath Schools'],
    ['Felix Moreau', 'Tidewater Hotels'],
    ['Ines Duarte', 'Orchard & Vine'],
    ['Caleb Brooks', 'Summit Robotics'],
    ['Mira Sato', 'Kestrel Insurance'],
    ['Ruben Ortega', 'Granite Peak Credit Union'],
    ['Elena Petrov', 'Saltmarsh Brewing'],
    ['Jonah Reyes', 'Silverleaf Health'],
    ['Tess Whitaker', 'Harbor Arts Council'],
    ['Amir Haddad', 'Redfern Architecture'],
    ['Lucy Chambers', 'Wildflower Foods'],
    ['Mateo Rossi', 'Ironwood Partners'],
    ['Nora Lindgren', 'Aurora Biotech'],
    ['Sam Ellison', 'Fieldstone Realty'],
    ['Yuki Tanaka', 'Paperkite Studio'],
    ['Ben Carter', 'Lakeside Rowing Club'],
    ['Priscilla Moon', 'Glasswing Software'],
    ['Oscar Nwosu', 'Cedar Hollow Farms'],
  ]
  const contacts = people.map(([name, company], i) => ({
    id: 'c' + (i + 1),
    name,
    company,
    email:
      name.split(' ')[0].toLowerCase() + '@' + company.toLowerCase().replace(/[^a-z]+/g, '') + '.example',
    phone: '+1 555 01' + String(10 + i).padStart(2, '0'),
    emailConsent: i % 3 !== 2,
    smsConsent: false,
    notes: ['Met at spring expo.', 'Referred by an existing client.', 'Prefers email follow-up.', ''][i % 4],
  }))
  const stageNames = ['Lead', 'Discovery call', 'Proposal sent', 'Negotiation', 'Won', 'Lost']
  const colors = ['#c5a263', '#9fa99a', '#829bb7', '#ab91b0', '#408567', '#bd7566']
  const stages = stageNames.map((name, i) => ({
    id: 's' + (i + 1),
    name,
    pipelineId: 'p1',
    color: colors[i],
    outcome: name === 'Won' ? 'won' : name === 'Lost' ? 'lost' : 'open',
  }))
  const owners = ['demo-owner', 'm-priya', 'm-marcus', 'm-sofia']
  const dealTitles = [
    'Annual partner summit',
    'Leadership offsite',
    'Product launch evening',
    'Holiday gala',
    'Board retreat',
    'Customer conference',
    'Sales kickoff',
    'Charity auction',
    'Team building weekend',
    'Investor dinner',
    'Trade show booth',
    'Graduation ceremony',
    'Wellness week',
    'Founders breakfast series',
    'Regional roadshow',
    'Awards night',
    'Hackathon venue',
    'Spring open house',
  ]
  const deals = dealTitles.map((title, i) => ({
    id: 'd' + (i + 1),
    title,
    contactId: contacts[i % contacts.length].id,
    stageId: stages[[0, 1, 2, 3, 4, 1, 2, 0, 3, 4, 5, 2, 1, 4, 0, 3, 2, 5][i]].id,
    value: [
      18000, 42000, 9500, 61000, 24000, 88000, 15500, 7200, 13000, 31000, 12000, 21000, 8800, 16400, 47000,
      26500, 19800, 6400,
    ][i],
    ownerId: owners[i % owners.length],
    updatedAt: iso(-((i * 3) % 20)),
    notes: i % 2 ? 'Waiting on venue shortlist.' : 'Budget confirmed verbally.',
  }))
  const projects = [
    ['pr1', 'Partner summit delivery', 'd5', 'm-priya', 21, 'Venue, catering and AV for 220 guests.'],
    ['pr2', 'Holiday gala production', 'd10', 'demo-owner', 35, 'Black-tie dinner with live band.'],
    ['pr3', 'Founders breakfast series', 'd14', 'm-tomas', 14, 'Monthly breakfast, six sessions.'],
    ['pr4', 'Internal: website refresh', '', 'm-sofia', 30, 'Refresh case studies and photo gallery.'],
  ].map(([id, name, dealId, ownerId, dueIn, description]) => ({
    id,
    name,
    dealId,
    ownerId,
    due: dateOnly(dueIn),
    description,
  }))
  const taskRows = [
    ['Confirm venue contract', 'pr1', 'm-priya', 2, true, false],
    ['Catering tasting', 'pr1', 'm-marcus', 6, false, false],
    ['AV walkthrough', 'pr1', 'm-tomas', 10, false, false],
    ['Event day', 'pr1', 'm-priya', 21, false, true],
    ['Send save-the-dates', 'pr2', 'demo-owner', -1, true, false],
    ['Book band', 'pr2', 'm-sofia', 5, false, false],
    ['Seating plan draft', 'pr2', 'demo-owner', 12, false, false],
    ['Gala night', 'pr2', 'demo-owner', 35, false, true],
    ['Speaker lineup', 'pr3', 'm-tomas', 3, false, false],
    ['Breakfast menu', 'pr3', 'm-grace', 4, false, false],
    ['First session', 'pr3', 'm-tomas', 14, false, true],
    ['Collect project photos', 'pr4', 'm-sofia', 7, false, false],
    ['Write two case studies', 'pr4', 'demo-owner', 15, false, false],
    ['Publish refresh', 'pr4', 'm-sofia', 30, false, true],
  ]
  const tasks = taskRows.map(([title, projectId, assigneeId, dueIn, done, milestone], i) => ({
    id: 't' + (i + 1),
    title,
    projectId,
    assigneeId,
    due: dateOnly(dueIn),
    done,
    milestone,
  }))
  const eventRows = [
    ['Pipeline review', 0, 9, 'demo-owner', true],
    ['Discovery call: Lumen Analytics', 0, 14, 'demo-owner', false],
    ['Venue visit: Tidewater Hotels', 1, 11, 'm-priya', true],
    ['Proposal workshop', 2, 15, 'm-marcus', true],
    ['Catering tasting', 6, 12, 'm-marcus', true],
    ['Client lunch: Stonebridge Law', 3, 12, 'demo-owner', false],
    ['Team stand-up', 1, 9, 'demo-owner', true],
    ['Team stand-up', 2, 9, 'demo-owner', true],
    ['AV walkthrough', 10, 10, 'm-tomas', true],
    ['Quarterly planning', 8, 13, 'm-priya', true],
  ]
  const events = eventRows.map(([title, dayOffset, hour, memberId, shared], i) => ({
    id: 'e' + (i + 1),
    title,
    start: iso(dayOffset, hour),
    end: iso(dayOffset, hour + 1),
    memberId,
    shared,
    notes: '',
  }))
  const posts = [
    ["Behind the scenes at last week's leadership offsite. Three days, zero dropped mics.", 'LinkedIn', 3],
    ['Now booking spring and summer events. Tell us what you are planning!', 'Instagram', 5],
    ['Five things we learned running a 400-person conference.', 'LinkedIn', 9],
  ].map(([text, platform, dayOffset], i) => ({
    id: 'sp' + (i + 1),
    text,
    platform,
    scheduledAt: iso(dayOffset, 9),
    status: 'draft',
    fileId: '',
  }))
  const payments = [
    ['pay1', 'd5', 12000, 'paid', -12],
    ['pay2', 'd10', 15500, 'pending', -2],
    ['pay3', 'd14', 8200, 'paid', -20],
  ].map(([id, dealId, amount, status, dayOffset]) => ({
    id,
    dealId,
    contactId: deals.find((d) => d.id === dealId).contactId,
    amount,
    status,
    url: '',
    createdAt: iso(dayOffset),
  }))
  return {
    company: 'Harborlight Events Co. (demo)',
    setupComplete: true,
    members,
    contacts,
    pipelines: [{ id: 'p1', name: 'Event bookings' }],
    stages,
    deals,
    projects,
    tasks,
    events,
    posts,
    files: [],
    messages: [],
    rules: [],
    payments,
  }
}

export function inboxRows(workspace) {
  const contact = (i) => workspace.contacts[i]
  const now = Date.now()
  const rows = [
    [
      0,
      'Re: Partner summit dates',
      'Thanks for the options. The second weekend works best for our leadership team. Can you hold it?',
      1,
    ],
    [
      4,
      'Discovery call follow-up',
      'Great chatting today. Attaching our rough headcount next week. Is a hybrid setup possible?',
      3,
    ],
    [7, 'Room block question', 'We can offer 60 rooms at the group rate if you confirm by Friday.', 6],
    [1, 'Clinic open house', 'Could you quote a small open house for about 80 guests in March?', 20],
    [
      5,
      'Contract redlines',
      'Our counsel has two small edits to the cancellation clause. Sending a marked-up copy.',
      26,
    ],
    [
      9,
      'Demo day logistics',
      'Do you handle power and Wi-Fi for robot demos, or should we bring our own?',
      30,
    ],
    [12, 'Tap takeover idea', 'Would love to pour at the holiday gala. Happy to discuss sponsorship.', 44],
    [2, 'Invoice received', 'Payment for the first milestone was sent this morning.', 50],
  ].map(([c, subject, body, hoursAgo], i) => ({
    id: 'demo-mail-' + (i + 1),
    memberId: 'demo-owner',
    channel: 'email',
    from: contact(c).name + ' <' + contact(c).email + '>',
    to: ownerEmail,
    subject,
    body,
    createdAt: new Date(now - hoursAgo * 3600000).toISOString(),
    read: i > 3,
    fileIds: [],
  }))
  rows.push({
    id: 'demo-mail-sent-1',
    memberId: 'demo-owner',
    channel: 'email',
    from: ownerEmail,
    to: contact(0).email,
    subject: 'Partner summit dates',
    body: 'Here are three weekend options for the summit. (Demo record: nothing was sent.)',
    createdAt: new Date(now - 30 * 3600000).toISOString(),
    read: true,
    fileIds: [],
    direction: 'sent',
  })
  rows.push({
    id: 'demo-mail-priya-1',
    memberId: 'm-priya',
    channel: 'email',
    from: contact(7).name + ' <' + contact(7).email + '>',
    to: 'priya@harborlight.example',
    subject: 'Venue visit confirmed',
    body: 'See you tomorrow at 11.',
    createdAt: new Date(now - 5 * 3600000).toISOString(),
    read: false,
    fileIds: [],
  })
  return rows
}
