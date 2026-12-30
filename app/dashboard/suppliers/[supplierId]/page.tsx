import Link from "next/link";
import { notFound } from "next/navigation";

import { ActionLink, MetricCard, PageIntro, Panel, currency } from "@/app/ui";
import { SupplierCommissionCopyButton } from "@/app/dashboard/supplier-commission-copy-button";
import { OrdersFiltersClient } from "@/app/dashboard/orders-filters-client";
import { requireAdmin } from "@/lib/auth";
import { ensureDb, sql } from "@/lib/db";
import { formatDateDDMMYY } from "@/lib/date-format";
import { getCurrencySetting } from "@/lib/settings";
import { getSupplierSummaries } from "@/lib/suppliers";
import { getQuickDateRange, isValidDateRange, type QuickDatePreset } from "@/lib/quick-date-range";
import { getOrdersFilterKey } from "@/lib/orders-filter-key";

type SupplierOrder = {
  id: number;
  customer_name: string;
  delivery_date: string;
  total: string;
  profit: string | null;
  profit_received: boolean;
  vendor_name: string;
  note: string;
  status: string;
  postcode: string;
  order_details: string;
};

export default async function SupplierDetailsPage({
  params, searchParams,
}: {
  params: Promise<{ supplierId: string }>;
  searchParams: Promise<{ period?: string; from?: string; to?: string }>;
}) {
  await requireAdmin();
  await ensureDb();

  const supplierId = Number((await params).supplierId);
  if (!Number.isInteger(supplierId) || supplierId <= 0) notFound();
  const queryParams = await searchParams;
  const presets: QuickDatePreset[] = ["today", "this-week", "this-month", "last-month", "this-quarter", "this-year", "ytd", "all", "custom"];
  const requestedPreset = presets.includes(queryParams.period as QuickDatePreset) ? queryParams.period as QuickDatePreset : "this-month";
  const presetRange = requestedPreset === "custom" ? { from: queryParams.from ?? "", to: queryParams.to ?? "" } : requestedPreset === "all" ? undefined : getQuickDateRange(requestedPreset);
  const dateRange = presetRange && isValidDateRange(presetRange.from, presetRange.to) ? presetRange : undefined;

  const ordersQuery: Promise<SupplierOrder[]> = sql`
    select id, customer_name, delivery_date::text, total::text, profit::text, profit_received, vendor_name, note, status, postcode, order_details
    from orders
    where supplier_id = ${supplierId}
      and (
        ${!dateRange}
        or booking_date between ${dateRange?.from ?? "1900-01-01"}::date and ${dateRange?.to ?? "2999-12-31"}::date
      )
  `;
  const [summaries, currencyCode, orders] = await Promise.all([
    getSupplierSummaries(),
    getCurrencySetting(),
    ordersQuery,
  ]);

  const supplier = summaries.find((item) => item.id === supplierId);
  if (!supplier) notFound();

  return (
    <div className="space-y-4">
      <PageIntro
        eyebrow="Supplier"
        title={supplier.name}
        description={supplier.contactDetails || "No contact details have been recorded."}
        action={<ActionLink href="/dashboard/suppliers" label="Back to Suppliers" />}
      />

      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        <MetricCard label="Total Orders" value={String(supplier.totalOrders)} tone="sky" />
        <MetricCard
          label="Delivered This Month"
          value={`${supplier.deliveredThisMonth} (${currency(supplier.deliveredValueThisMonth, currencyCode)})`}
          tone="emerald"
        />
        <MetricCard
          label="Undelivered This Month"
          value={`${supplier.undeliveredThisMonth} (${currency(supplier.undeliveredValueThisMonth, currencyCode)})`}
          tone="rose"
        />
        <MetricCard label="Total Order Value" value={currency(supplier.totalOrderValue, currencyCode)} tone="violet" />
        <MetricCard label="Total Profit" value={currency(supplier.totalProfit, currencyCode)} tone="amber" />
      </section>

      <OrdersFiltersClient initialPreset={requestedPreset} initialFrom={queryParams.from} initialTo={queryParams.to} dateField="booking" showDateField={false} activeKey={getOrdersFilterKey({ period: requestedPreset, from: queryParams.from, to: queryParams.to, dateField: "booking" })}>
      <Panel
        title="Supplier Orders"
        subtitle="Every order assigned to this supplier, including postcode, individual value, profit, and notes."
      >
        <div className="mb-4 flex justify-end">
          <SupplierCommissionCopyButton
            currencyCode={currencyCode}
            orders={orders
              .filter((order) => order.profit !== null && !order.profit_received)
              .map((order) => ({
                postcode: order.postcode,
                orderDetails: order.order_details,
                total: Number(order.total),
                commission: Number(order.profit),
              }))}
          />
        </div>
        {orders.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-500">No orders assigned to this supplier yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="text-left text-slate-500">
                <tr>
                  <th className="pb-3 pr-4">Order</th>
                  <th className="pb-3 pr-4">Customer</th>
                  <th className="pb-3 pr-4">Delivery</th>
                  <th className="pb-3 pr-4">Postcode</th>
                  <th className="pb-3 pr-4">Notes</th>
                  <th className="pb-3 pr-4">Status</th>
                  <th className="pb-3 pr-4">Order Value</th>
                  <th className="pb-3">Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {orders.map((order) => (
                  <tr key={order.id}>
                    <td className="py-3 pr-4 font-medium">
                      <Link
                        href={`/dashboard/orders?modal=details&order=${order.id}`}
                        className="font-semibold text-slate-900 underline-offset-2 hover:text-amber-700 hover:underline"
                      >
                        #{order.id}
                      </Link>
                    </td>
                    <td className="py-3 pr-4">{order.customer_name}</td>
                    <td className="py-3 pr-4">{formatDateDDMMYY(order.delivery_date)}</td>
                    <td className="py-3 pr-4">{order.postcode || "-"}</td>
                    <td className="py-3 pr-4 max-w-xs truncate text-slate-600" title={order.note}>
                      {order.note || "-"}
                    </td>
                    <td className="py-3 pr-4 capitalize">{order.status}</td>
                    <td className="py-3 pr-4 font-medium">{currency(Number(order.total), currencyCode)}</td>
                    <td className={`py-3 font-semibold ${order.profit_received ? "text-emerald-700" : "text-rose-700"}`}>
                      {order.profit === null ? "—" : currency(Number(order.profit), currencyCode)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      </OrdersFiltersClient>
    </div>
  );
}
