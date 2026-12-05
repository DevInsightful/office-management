import { createOrderAction, deleteOrderAction, updateOrderAction, updateOrderCommissionAction, updateOrderVendorFinanceAction } from "@/app/actions";
import { OrdersTableClient } from "@/app/dashboard/client-tables";
import { OrderForm } from "@/app/dashboard/order-form";
import { OrderCopyButton } from "@/app/dashboard/order-copy-button";
import { PendingSubmitButton } from "@/app/pending-controls";
import { ActionLink, MetricCard, ModalFrame, PageIntro, currency } from "@/app/ui";
import { requireUser } from "@/lib/auth";
import { getOrderProcessors, getOrdersData } from "@/lib/orders";
import { OrdersFiltersClient } from "@/app/dashboard/orders-filters-client";
import { getQuickDateRange, isValidDate, isValidDateRange, type QuickDatePreset } from "@/lib/quick-date-range";
import { getOrdersFilterKey } from "@/lib/orders-filter-key";
import { formatDateDDMMYY } from "@/lib/date-format";
import { ensureDb, sql } from "@/lib/db";

export default async function OrdersPage({
  searchParams,
}: {
  searchParams?: Promise<{ modal?: string; order?: string; period?: string; from?: string; to?: string; dateField?: string; error?: string }>;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const params = searchParams ? await searchParams : undefined;
  const presets: QuickDatePreset[] = ["today", "this-week", "this-month", "last-month", "this-quarter", "this-year", "ytd", "all", "custom"];
  const requestedPreset = presets.includes(params?.period as QuickDatePreset) ? params?.period as QuickDatePreset : "this-month";
  const urlRange = { from: params?.from ?? "", to: params?.to ?? "" };
  const requestedRange = requestedPreset === "custom"
    ? urlRange
    : requestedPreset === "all"
      ? { from: "", to: getQuickDateRange("today").to }
      : getQuickDateRange(requestedPreset);
  const dateRange = requestedPreset === "all"
    ? isValidDate(requestedRange.to) ? requestedRange : undefined
    : isValidDateRange(requestedRange.from, requestedRange.to) ? requestedRange : undefined;
  const dateField = params?.dateField === "delivery" || params?.dateField === "either"
    ? params.dateField
    : "booking";
  const user = await requireUser();
  const data = await getOrdersData(user, dateRange, dateField);
  const canManageStatus = user.role !== "employee";
  await ensureDb();
  const processors = canManageStatus ? await getOrderProcessors() : [];
  const suppliers = canManageStatus ? await sql<{ id: number; name: string }[]>`select id, name from suppliers order by name` : [];
  const modal = params?.modal;
  const selectedOrderId = Number(params?.order ?? 0);
  const selectedOrder = data.orders.find((order) => order.id === selectedOrderId) ?? null;

  return (
    <div className="min-w-0 overflow-x-hidden space-y-4">
      <PageIntro
        eyebrow="Orders"
        title={user.role === "employee" ? "My orders" : "Orders and deliveries"}
        description={
          user.role === "employee"
            ? "Create your own orders, upload one image per order, and track your current order statuses."
            : "Create orders, review all employee orders, and update statuses like approved, rejected, cancelled, or delivered."
        }
        action={<ActionLink href="/dashboard/orders?modal=create-order" label="Create Order" />}
      />

      {params?.error === "image_upload_failed" ? <p role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">The image could not be uploaded. Please try again.</p> : null}
      {params?.error === "image_too_large" ? <p role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">The optimized image must be 750 KB or smaller. Choose another image.</p> : null}

      <OrdersFiltersClient
          initialPreset={requestedPreset}
          initialFrom={params?.from}
          initialTo={params?.to}
          dateField={dateField}
          activeKey={getOrdersFilterKey({
            period: requestedPreset,
            from: requestedPreset === "custom" ? params?.from : undefined,
            to: requestedPreset === "custom" ? params?.to : undefined,
            dateField,
          })}
      >
          <section className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <MetricCard label="Total Orders" value={String(data.metrics.totalOrders)} tone="sky" />
            <MetricCard label="Delivered" value={String(data.metrics.completedOrders)} tone="emerald" />
            <MetricCard label="Cancelled" value={String(data.metrics.cancelledOrders)} tone="amber" />
            <MetricCard label="Pending" value={String(data.metrics.pendingOrders)} tone="violet" />
          </section>

          <section aria-label="Order financial insights" className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <MetricCard label="Total Order Value" value={currency(data.metrics.totalOrderValue, data.currency)} tone="sky" />
            {canManageStatus ? <MetricCard label="Profit Received" value={currency(data.metrics.profitReceived, data.currency)} tone="emerald" /> : null}
            {canManageStatus ? <MetricCard label="Total Profit" value={currency(data.metrics.totalProfit, data.currency)} tone="amber" /> : null}
          </section>

          <div className="mt-4">
            <OrdersTableClient orders={data.orders} canManageStatus={canManageStatus} currencyCode={data.currency} processors={processors} />
          </div>
      </OrdersFiltersClient>

      {modal === "create-order" && (
        <ModalFrame
          title="Create Order"
          subtitle={`CSR will be ${user.fullName}. All fields are required except description.`}
          closeHref="/dashboard/orders"
        >
          <OrderForm
            today={today}
            action={createOrderAction}
            suppliers={suppliers}
            isAdmin={canManageStatus}
            submitLabel="Create order"
            pendingLabel="Creating order..."
          />
        </ModalFrame>
      )}

      {modal === "details" && selectedOrder && (
        <ModalFrame
          title={`Order #${selectedOrder.id}`}
          subtitle="Full order details and image preview."
          closeHref="/dashboard/orders"
        >
          <div className="mb-4 flex flex-wrap items-center justify-end gap-2">
            <OrderCopyButton order={selectedOrder} currencyCode={data.currency} />
            <ActionLink href={`/dashboard/orders?modal=edit-order&order=${selectedOrder.id}`} label="Edit Order" />
            <form action={deleteOrderAction}>
              <input type="hidden" name="orderId" value={selectedOrder.id} />
              <PendingSubmitButton
                idleLabel="Delete Order"
                pendingLabel="Deleting..."
                className="inline-flex items-center justify-center gap-3 rounded-2xl border border-rose-200 px-4 py-3 text-sm font-semibold text-rose-700 transition hover:bg-rose-50"
                pendingClassName="cursor-not-allowed bg-rose-50 text-rose-400 hover:bg-rose-50"
              />
            </form>
          </div>
          <div className="grid gap-4 lg:grid-cols-[1.1fr_0.9fr]">
            <div className="space-y-3 rounded-3xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
              <p><span className="font-semibold text-slate-900">Note:</span> {selectedOrder.note}</p>
              <p><span className="font-semibold text-slate-900">CSR:</span> {selectedOrder.csrName}</p>
              <p><span className="font-semibold text-slate-900">ID Name:</span> {selectedOrder.idName}</p>
              <p><span className="font-semibold text-slate-900">Booking Date:</span> {formatDateDDMMYY(selectedOrder.bookingDate)}</p>
              <p><span className="font-semibold text-slate-900">Delivery Date:</span> {formatDateDDMMYY(selectedOrder.deliveryDate)}</p>
              <p><span className="font-semibold text-slate-900">Customer Name:</span> {selectedOrder.customerName}</p>
              <p><span className="font-semibold text-slate-900">Address:</span> {selectedOrder.address}</p>
              <p><span className="font-semibold text-slate-900">Postcode:</span> {selectedOrder.postcode || "-"}</p>
              <p><span className="font-semibold text-slate-900">Phone Number:</span> {selectedOrder.phoneNumber}</p>
              <p><span className="font-semibold text-slate-900">Order Details:</span> {selectedOrder.orderDetails}</p>
              <p><span className="font-semibold text-slate-900">Color:</span> {selectedOrder.color}</p>
              <p><span className="font-semibold text-slate-900">Price:</span> {currency(selectedOrder.price, data.currency)}</p>
              <p><span className="font-semibold text-slate-900">Free Delivery:</span> {selectedOrder.freeDelivery ? "Yes" : "No"}</p>
              <p><span className="font-semibold text-slate-900">Delivery Price:</span> {currency(selectedOrder.deliveryPrice, data.currency)}</p>
              <p><span className="font-semibold text-slate-900">Free Parking:</span> {selectedOrder.freeParking ? "Yes" : "No"}</p>
              <p><span className="font-semibold text-slate-900">Total:</span> {currency(selectedOrder.total, data.currency)}</p>
              <p><span className="font-semibold text-slate-900">Payment Method:</span> {selectedOrder.paymentMethod}</p>
              <p><span className="font-semibold text-slate-900">Status:</span> {selectedOrder.status}</p>
              {canManageStatus ? <p><span className="font-semibold text-slate-900">Processed By:</span> {selectedOrder.processedByName || "-"}</p> : null}
              {canManageStatus ? <p><span className="font-semibold text-slate-900">Commission:</span> {currency(selectedOrder.commissionAmount, data.currency)}</p> : null}
              {canManageStatus ? <>
                <p><span className="font-semibold text-slate-900">Vendor:</span> {selectedOrder.supplierName || "-"}</p>
                <p><span className="font-semibold text-slate-900">Vendor Cost (calculated):</span> {selectedOrder.profit === null ? "—" : currency(selectedOrder.vendorCost, data.currency)}</p>
                <p><span className="font-semibold text-slate-900">Profit:</span> <span className={selectedOrder.profitReceived ? "font-semibold text-emerald-700" : selectedOrder.profit !== null ? "font-semibold text-rose-700" : "text-amber-700"}>{selectedOrder.status === "delivered" && selectedOrder.profit === null ? "Delivered but profit not added" : selectedOrder.profit === null ? "—" : currency(selectedOrder.profit, data.currency)}</span></p>
              </> : null}
              <p><span className="font-semibold text-slate-900">Notes:</span> {selectedOrder.notes || "-"}</p>
              <p><span className="font-semibold text-slate-900">Description:</span> {selectedOrder.description || "No extra description."}</p>
            </div>
            <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4">
              <img
                src={selectedOrder.imageUrl}
                alt={selectedOrder.customerName}
                className="h-auto w-full rounded-2xl border border-slate-200 object-cover"
              />
            </div>
          </div>
          {canManageStatus && selectedOrder.status === "delivered" && selectedOrder.csrRole === "employee" ? (
            <form action={updateOrderCommissionAction} className="mt-4 rounded-3xl border border-slate-200 bg-white p-4">
              <input type="hidden" name="orderId" value={selectedOrder.id} />
              <div className="grid gap-3 md:grid-cols-[1fr_auto] md:items-end">
                <div>
                  <label className="mb-2 block text-sm font-medium text-slate-700">Employee CSR commission</label>
                  <input
                    name="commissionAmount"
                    type="number"
                    min="0"
                    step="0.01"
                    defaultValue={selectedOrder.commissionAmount}
                    className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm outline-none transition focus:border-amber-400"
                  />
                </div>
                <PendingSubmitButton
                  idleLabel="Save commission"
                  pendingLabel="Saving..."
                  className="inline-flex items-center justify-center gap-3 rounded-2xl bg-slate-950 px-4 py-3 text-sm font-semibold text-white transition hover:bg-slate-800"
                  pendingClassName="cursor-not-allowed bg-slate-700 hover:bg-slate-700"
                />
              </div>
            </form>
          ) : null}
          {canManageStatus ? (
            <form action={updateOrderVendorFinanceAction} className="mt-4 rounded-3xl border border-amber-200 bg-amber-50/60 p-4">
              <input type="hidden" name="orderId" value={selectedOrder.id} />
              <p className="mb-3 text-sm font-semibold text-slate-900">Supplier and order profit</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-sm font-medium text-slate-700">Supplier
                  <select name="supplierId" defaultValue={selectedOrder.supplierId ?? ""} className="mt-2 w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm outline-none">
                    <option value="">No supplier selected</option>
                    {suppliers.map((supplier: { id: number; name: string }) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
                  </select>
                </label>
                {selectedOrder.status === "delivered" ? <label className="text-sm font-medium text-slate-700">Profit
                  <input name="profit" type="number" min="0" step="0.01" defaultValue={selectedOrder.profit ?? ""} className="mt-2 w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm outline-none" />
                </label> : <p className="self-center text-sm text-slate-600">Profit can be entered after this order is delivered.</p>}
                <label className="inline-flex items-center gap-3 self-center text-sm font-medium text-slate-700">
                  <input type="hidden" name="profitReceived" value="false" />
                  <input type="checkbox" name="profitReceived" value="true" defaultChecked={selectedOrder.profitReceived} disabled={selectedOrder.profit === null} className="size-4 accent-emerald-600 disabled:cursor-not-allowed disabled:opacity-40" />
                  Profit received
                </label>
              </div>
              <div className="mt-3 flex justify-end">
                <PendingSubmitButton idleLabel="Save" pendingLabel="Saving..." className="inline-flex items-center justify-center rounded-2xl bg-slate-950 px-4 py-3 text-sm font-semibold text-white transition hover:bg-slate-800" pendingClassName="cursor-not-allowed bg-slate-700" />
              </div>
            </form>
          ) : null}
        </ModalFrame>
      )}

      {modal === "edit-order" && selectedOrder && (
        <ModalFrame
          title={`Edit Order #${selectedOrder.id}`}
          subtitle="Update the order details and replace the image if needed."
          closeHref={`/dashboard/orders?modal=details&order=${selectedOrder.id}`}
        >
          <OrderForm
            today={today}
            action={updateOrderAction}
            submitLabel="Update order"
            pendingLabel="Updating order..."
            requireImage={false}
            suppliers={suppliers}
            isAdmin={canManageStatus}
            initialValues={{
              id: selectedOrder.id,
              note: selectedOrder.note,
              idName: selectedOrder.idName,
              bookingDate: selectedOrder.bookingDate,
              deliveryDate: selectedOrder.deliveryDate,
              customerName: selectedOrder.customerName,
              address: selectedOrder.address,
              postcode: selectedOrder.postcode,
              phoneNumber: selectedOrder.phoneNumber,
              orderDetails: selectedOrder.orderDetails,
              color: selectedOrder.color,
              price: selectedOrder.price,
              freeDelivery: selectedOrder.freeDelivery,
              deliveryPrice: selectedOrder.deliveryPrice,
              freeParking: selectedOrder.freeParking,
              paymentMethod: selectedOrder.paymentMethod,
              description: selectedOrder.description,
              imageUrl: selectedOrder.imageUrl,
              notes: selectedOrder.notes,
              supplierId: selectedOrder.supplierId,
            }}
          />
        </ModalFrame>
      )}
    </div>
  );
}
