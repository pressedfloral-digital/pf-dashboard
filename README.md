This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Customer turnaround integration

`GET /api/internal/customer-turnaround` accepts
`location` (`Utah` or `Georgia`), `intakeMonday` (`YYYY-MM-DD`) and
`lineItemId` (decimal Shopify line item ID). The
[Pressed Floral API](https://github.com/pressedfloral-digital/pressed-floral-api-master)
authenticates the customer, verifies item ownership and resolves the studio
and intake cohort before calling this route.

The route reads the newest sent Bloom Update for that studio and requires an
exact match for the requested Monday. It adds the published week offset to the
Monday of the sent week in the studio's timezone and returns only
`estimatedDesignDate` (a Monday in `YYYY-MM-DD` format) and `updateSentAt`
(a timestamp with timezone). It returns 204 for absent or ambiguous matches
and lines switched to bloom stock, and 503 if a required lookup fails.

Deploy Ops first and set the server-only `CUSTOMER_TURNAROUND_READ_SECRET`.
Requests use `Authorization: Bearer <secret>`. Without the configured secret,
Ops returns 204 and skips storage reads. After the route is available, set
`CustomerTurnaround__OpsBaseUrl` to the Ops HTTPS origin and
`CustomerTurnaround__ReadSecret` to the same secret in the Pressed Floral API.
The API integration stays disabled if either API setting is unset.
