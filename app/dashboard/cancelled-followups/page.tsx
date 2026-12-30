import { ActionLink, PageIntro } from "@/app/ui";
import { CancelledOrderFollowups } from "@/app/dashboard/cancelled-order-followups";
import { requireAdmin } from "@/lib/auth";
import { ensureDb, sql } from "@/lib/db";
import { getQuickDateRange } from "@/lib/quick-date-range";

type FollowupRow = {
  id: number;
  customer_name: string;
  phone_number: string;
  booking_date: string;
  delivery_date: string;
  order_details: string;
  postcode: string;
  follow_up_status: string;
  next_follow_up_date: string | null;
  follow_up_note: string;
  history_count: number;
};

export default async function CancelledFollowupsPage() {
  await requireAdmin();
  await ensureDb();

  const rows: FollowupRow[] = await sql<FollowupRow[]>`
    select o.id, o.customer_name, o.phone_number, o.booking_date::text, o.delivery_date::text,
      o.order_details, o.postcode, coalesce(f.follow_up_status, 'not_contacted') as follow_up_status,
      f.next_follow_up_date::text, coalesce(f.note, '') as follow_up_note,
      (select count(*)::int from order_followup_history h where h.order_id = o.id) as history_count
    from orders o
    left join order_followups f on f.order_id = o.id
    where o.status = 'cancelled'
    order by case when f.next_follow_up_date <= current_date then 0 else 1 end,
      f.next_follow_up_date asc nulls last, o.booking_date desc, o.id desc
  `;

  return (
    <div className="space-y-4">
      <PageIntro
        eyebrow="Follow-up workspace"
        title="Cancelled Order Follow-ups"
        description="Contact customers about cancelled orders and keep follow-up dates and notes in one place."
        action={<ActionLink href="/dashboard/orders" label="Back to Orders" />}
      />
      <CancelledOrderFollowups
        today={getQuickDateRange("today").to}
        orders={rows.map((row) => ({
          id: row.id,
          customerName: row.customer_name,
          phoneNumber: row.phone_number,
          bookingDate: row.booking_date,
          deliveryDate: row.delivery_date,
          orderDetails: row.order_details,
          postcode: row.postcode,
          followUpStatus: row.follow_up_status,
          nextFollowUpDate: row.next_follow_up_date,
          followUpNote: row.follow_up_note,
          historyCount: Number(row.history_count),
        }))}
      />
    </div>
  );
}
