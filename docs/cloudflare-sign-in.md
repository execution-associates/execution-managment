# Sign in with Cloudflare

Members can sign in through Cloudflare Access instead of a password. Password sign-in keeps working. The CRM still decides who is a member and what they may do: Access only proves the email address.

## Set up

1. In the Cloudflare account that serves the CRM, open **Zero Trust → Access → Applications** and add a self-hosted application for `crm.example.org/sso`. Include the `/sso` path. Protecting the whole hostname would block `/mcp`, app sign-in, webhooks and calendar feeds.
2. Choose the identity providers, and allow only the people who should sign in this way.
3. Set these variables on the Worker and deploy:

| Variable             | Value                                                                                                                                   |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `ACCESS_TEAM_DOMAIN` | Your team domain, such as `team-name.cloudflareaccess.com`                                                                              |
| `ACCESS_AUD`         | The application's audience (AUD) tag                                                                                                    |
| `ACCESS_MEMBERS`     | Optional. Links a Cloudflare login to a member with a different work email: `login@example.com=member@example.org`, separated by commas |

`PUBLIC_URL` must be the CRM's HTTPS address. Without valid values, `/sso` answers 404 and the button stays hidden.

## How it works

**Sign in with Cloudflare** on the sign-in screen opens `/sso`. The Worker checks the signature, issuer, audience and expiry of the Access assertion, then finds the active member with that email, or the one it is linked to in `ACCESS_MEMBERS`. It never creates members or changes roles. An app connection in progress resumes after sign-in.

The CRM session is the same as after a password: seven days, and ended by sign-out, suspension, an email change or **Revoke sessions**. Removing someone from the Access application stops new sign-ins but not a session they already have, so suspend the member too.

Anyone who controls a login linked in `ACCESS_MEMBERS` can sign in as that member. Treat a change to it like a change to an administrator's password.
