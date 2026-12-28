export const salesforceSetup = {
  label: 'Salesforce',
  fields: ['salesforceOrigin', 'clientId', 'key'],
  scopes: ['api'],
  steps: [
    'In Salesforce Setup, copy the current HTTPS URL from My Domain. Use your organization or sandbox domain, not a Lightning page.',
    'Create a dedicated integration user with API Enabled. Grant only Read on Accounts, Contacts and the fields you want to transfer. Limit record visibility to the intended records.',
    'For deals, allow reading Opportunities, stages and primary contact roles. For unconverted leads, allow reading Leads. Report access is optional.',
    'In External Client App Manager, create an External Client App. Enable OAuth, select Manage user data via APIs (api) and enable the Client Credentials Flow.',
    'Under the app policies, set the Run As user to your read-only integration user. The api scope itself permits writes if the user has them.',
    'Copy the consumer key and consumer secret into the connection form only. Disconnect and revoke access in Salesforce when finished.',
  ],
}
