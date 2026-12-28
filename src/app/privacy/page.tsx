import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Privacy Policy | Poshakh Fabrics',
  description: 'How Poshakh Fabrics collects, uses, stores, and protects customer data, including data received from the Amazon Selling Partner API.',
}

const CONTACT = 'contact@poshakhfabrics.com'
const LAST_UPDATED = 'November 30, 2026'

export default function PrivacyPolicyPage() {
  return (
    <main className="min-h-screen bg-white text-gray-900">
      <article className="max-w-3xl mx-auto px-6 py-12">
        <header className="mb-10 border-b border-gray-200 pb-6">
          <h1 className="text-3xl font-bold tracking-tight">Privacy Policy</h1>
          <p className="mt-2 text-sm text-gray-500">Last updated: {LAST_UPDATED}</p>
        </header>

        <Section title="1. Who we are">
          <p>
            Poshakh Fabrics (&quot;Poshakh&quot;, &quot;we&quot;, &quot;us&quot;) is an apparel
            brand that designs, manufactures, sells, and ships its own products to customers in
            India through our website and online marketplaces including Amazon.in and Shopify.
            This policy explains what personal data we collect, how we use it, how we protect it,
            and the choices you have.
          </p>
        </Section>

        <Section title="2. Information we collect">
          <p>We collect only what is necessary to fulfil your order and meet our legal obligations:</p>
          <List>
            <li><strong>Order details:</strong> order number, items purchased, sizes, quantity, price, taxes, payment status, and order timestamps.</li>
            <li><strong>Shipping information:</strong> your name, full shipping address, city, state, pincode, and phone number, so the courier can deliver your parcel.</li>
            <li><strong>Contact information:</strong> email address, where provided by the marketplace, used to send you order updates and the GST-compliant tax invoice.</li>
            <li><strong>Marketplace identifiers:</strong> Amazon Order ID, Shopify Order ID, and similar references that let us match an order to your purchase on that platform.</li>
            <li><strong>Marketing preferences:</strong> whether you agreed to receive offers on WhatsApp or email and to see our ads, when and where you agreed (for example at our store billing counter, our website checkout, or our WhatsApp opt-in link), and when you opted out.</li>
          </List>
          <p>
            We do not collect or store payment card numbers, bank account numbers, government IDs,
            biometric data, location data, or any sensitive personal information. Payments are
            processed by the marketplace (Amazon, Shopify) or its payment partners, never by us.
          </p>
        </Section>

        <Section title="3. Data received from Amazon">
          <p>
            When you place an order on Amazon.in, Amazon shares limited order and shipping
            information with us through the Amazon Selling Partner API so we can fulfil and ship
            your order. We use this data only for order fulfilment, customer service, returns and
            exchanges, tax invoicing, and other purposes permitted by the Amazon Services API
            Developer Agreement and the Amazon Acceptable Use Policy. We do not use Amazon
            information for advertising, marketing messages, profiling, resale, or any purpose
            unrelated to fulfilling your order. Amazon customers are added to our marketing list
            only if they separately opt in to it themselves, for example through our WhatsApp
            opt-in link.
          </p>
        </Section>

        <Section title="4. How we use your information">
          <List>
            <li>To process your order, generate the packing slip, and print the shipping label.</li>
            <li>To hand your parcel over to a courier partner for delivery to the address you provided.</li>
            <li>To send order status updates and respond to questions about your purchase.</li>
            <li>To handle returns, exchanges, refunds, and warranty claims.</li>
            <li>To issue a GST-compliant tax invoice as required by Indian law.</li>
            <li>To prevent fraud, debug operational issues, and improve our internal systems.</li>
            <li>To meet our legal, accounting, and tax obligations.</li>
          </List>
          <p>We do not sell your personal information.</p>
        </Section>

        <Section title="4A. Marketing with your consent">
          <p>
            If you agree, at our store, on our website or through our WhatsApp opt-in link, we use
            your name, phone number and email address to:
          </p>
          <List>
            <li>Send you new arrivals, offers and order-related updates on WhatsApp and email.</li>
            <li>Show you relevant Poshakh ads on Meta platforms (Facebook and Instagram). For this we upload your phone number and email to Meta only in hashed (SHA-256) form, so Meta can match them to existing accounts. Meta does not use them for any other advertiser.</li>
          </List>
          <p>
            Marketing is always optional and is never a condition of purchase. You can withdraw
            consent at any time by replying STOP on WhatsApp, using the unsubscribe link in any
            email, or writing to us. We will stop within 7 days and keep only a record of your
            opt-out so we do not contact you again.
          </p>
        </Section>

        <Section title="5. How we share your information">
          <p>We share personal data only with the parties necessary to deliver your order and, where you have agreed to marketing, to send you offers:</p>
          <List>
            <li><strong>Couriers / logistics providers:</strong> name, address, phone, and order weight, so your parcel can be delivered.</li>
            <li><strong>Marketplaces (Amazon, Shopify):</strong> shipment status, tracking numbers, and similar order events.</li>
            <li><strong>Hosting and infrastructure subprocessors:</strong> Vercel Inc. (application hosting) and Supabase Inc. (managed PostgreSQL database). These vendors process data on our behalf under contractual confidentiality and security obligations and do not use it for their own purposes.</li>
            <li><strong>Tax authorities and regulators:</strong> where required by Indian law.</li>
            <li><strong>Messaging and advertising providers (only with your marketing consent):</strong> our WhatsApp Business messaging provider and email service provider to deliver messages, and Meta Platforms to show you our ads using hashed contact details.</li>
          </List>
          <p>We do not sell personal data or share it with data brokers, and we never let other businesses use it for their own marketing.</p>
        </Section>

        <Section title="6. How we protect your information">
          <List>
            <li><strong>Encryption in transit:</strong> all data is transmitted over TLS (HTTPS).</li>
            <li><strong>Encryption at rest:</strong> personal data is stored in a managed PostgreSQL database with AES-256 disk encryption and provider-managed keys.</li>
            <li><strong>Access control:</strong> only named, authenticated employees with a documented business need can access personal data. Multi-factor authentication is required on every system that handles customer data.</li>
            <li><strong>Secrets management:</strong> API tokens and database credentials are stored as encrypted environment variables, never in source code, and rotated when staff with access leave.</li>
            <li><strong>Logging and monitoring:</strong> authentication, deployment, and database events are logged and reviewed for suspicious activity.</li>
            <li><strong>Backups:</strong> encrypted backups are stored in a geographically separate location with point-in-time recovery.</li>
            <li><strong>Vulnerability management:</strong> dependencies and code are scanned regularly; critical issues are remediated promptly.</li>
          </List>
        </Section>

        <Section title="7. How long we keep your information">
          <p>
            We retain personal data only as long as necessary to fulfil the purpose for which it
            was collected:
          </p>
          <List>
            <li><strong>Shipping information (name, address, phone):</strong> retained while the order is being fulfilled and during the applicable returns/exchanges window, then deleted or anonymised, except where a longer period is required by law.</li>
            <li><strong>Order and tax records:</strong> retained for the period required by Indian tax and accounting laws, after which they are deleted.</li>
            <li><strong>Operational logs:</strong> retained for up to 12 months for security and audit purposes, then deleted.</li>
            <li><strong>Marketing contacts:</strong> kept until you opt out or for 3 years after your last purchase or interaction, whichever is earlier. Opt-out records are kept so we can honour your choice.</li>
          </List>
        </Section>

        <Section title="8. Your rights">
          <p>You may contact us to:</p>
          <List>
            <li>Access the personal data we hold about you.</li>
            <li>Correct inaccurate or incomplete information.</li>
            <li>Request deletion of your personal data, subject to our legal retention obligations.</li>
            <li>Object to or restrict certain processing.</li>
            <li>Withdraw consent where processing is based on consent.</li>
          </List>
          <p>
            To exercise any of these rights, email us at{' '}
            <a className="text-emerald-700 underline" href={`mailto:${CONTACT}`}>{CONTACT}</a>.
            We will respond within 30 days.
          </p>
        </Section>

        <Section title="9. Children">
          <p>
            Our products and services are not directed to children under 18. We do not knowingly
            collect personal information from children. If you believe we have inadvertently
            collected information from a child, please contact us and we will delete it.
          </p>
        </Section>

        <Section title="10. International transfers">
          <p>
            Your information is processed in India and may be processed by our infrastructure
            subprocessors in other jurisdictions where they operate data centers. Where data is
            transferred internationally, we rely on the security and contractual safeguards
            provided by those subprocessors.
          </p>
        </Section>

        <Section title="11. Changes to this policy">
          <p>
            We may update this policy from time to time. The &quot;Last updated&quot; date at the
            top of this page reflects the most recent change. Material changes will be highlighted
            on this page.
          </p>
        </Section>

        <Section title="12. Contact us">
          <p>
            For any privacy or data protection question — including data access, correction,
            deletion requests, or to report a security concern — please contact:
          </p>
          <p className="mt-3">
            <strong>Poshakh Fabrics</strong>
            <br />
            Email:{' '}
            <a className="text-emerald-700 underline" href={`mailto:${CONTACT}`}>{CONTACT}</a>
          </p>
          <p className="mt-3 text-sm text-gray-600">
            We acknowledge security and incident reports within 4 business hours during business
            hours, and aim to respond to all other privacy requests within 30 days.
          </p>
        </Section>
      </article>
    </main>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="text-xl font-semibold mb-3">{title}</h2>
      <div className="space-y-3 text-[15px] leading-relaxed text-gray-800">{children}</div>
    </section>
  )
}

function List({ children }: { children: React.ReactNode }) {
  return <ul className="list-disc pl-6 space-y-1.5">{children}</ul>
}
