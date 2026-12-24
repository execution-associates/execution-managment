import type { Column } from './record-views'

// Static columns only. A team layout can never embed an exported record or a private field.
export const viewColumns: Record<'Contacts' | 'Pipeline' | 'Projects', Column[]> = {
  Contacts: [
    { key: 'name', label: 'Name' },
    { key: 'company', label: 'Company' },
    { key: 'email', label: 'Email' },
    { key: 'phone', label: 'Phone' },
    { key: 'tags', label: 'Tags' },
    { key: 'emailConsent', label: 'Email consent' },
    { key: 'smsConsent', label: 'SMS consent' },
  ],
  Pipeline: [
    { key: 'title', label: 'Deal' },
    { key: 'stage', label: 'Stage' },
    { key: 'value', label: 'Value', type: 'number' },
    { key: 'owner', label: 'Owner' },
    { key: 'contact', label: 'Contact' },
    { key: 'updated', label: 'Updated', type: 'datetime' },
  ],
  Projects: [
    { key: 'name', label: 'Project' },
    { key: 'status', label: 'Health' },
    { key: 'owner', label: 'Owner' },
    { key: 'due', label: 'Due', type: 'date' },
    { key: 'open', label: 'Open tasks', type: 'number' },
    { key: 'blocked', label: 'Blocked', type: 'number' },
    { key: 'milestones', label: 'Milestones remaining', type: 'number' },
  ],
}
