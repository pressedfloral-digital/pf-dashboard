# Sending Design Quality scores on Slack

"Send to designers" on Design Quality → Grading sends each designer a private
Slack message with their week's score and feedback. It needs three things set
up once.

1. **Database.** Run `supabase/migrations/20261217000000_design_quality_slack.sql` in Supabase.
2. **Slack app.** At https://api.slack.com/apps, create an app in the Pressed
   Floral workspace with these bot token scopes, then install it:
   - `chat:write` and `im:write` to send direct messages
   - `users:read` to list people when matching accounts
3. **Token.** Add the bot token (`xoxb-…`) to the dashboard's Vercel project as
   `SLACK_BOT_TOKEN`, for Production only so preview sites can't message anyone.
   Set `NEXT_PUBLIC_APP_URL` to the dashboard's address if it isn't already, so
   the link in the message opens the right site. Then redeploy.

Managers can only send to designers at their own location (set in Team Access).
General managers and admins can send to anyone.

The first time, a manager picks each designer's Slack account in the send
window. It's remembered after that.
