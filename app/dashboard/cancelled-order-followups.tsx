"use client";

import { useMemo, useState } from "react";
import { saveCancelledOrderFollowupAction } from "@/app/actions";
import { Panel, inputClass, primaryButton } from "@/app/ui";
import { formatDateDDMMYY } from "@/lib/date-format";

type FollowupOrder = {
  id: number;
  customerName: string;
  phoneNumber: string;
  bookingDate: string;
  deliveryDate: string;
  orderDetails: string;
  postcode: string;
  followUpStatus: string;
  nextFollowUpDate: string | null;
  followUpNote: string;
  historyCount: number;
};

const STATUS_LABELS: Record<string, string> = {
  not_contacted: "Not contacted",
  message_sent: "Message sent",
  replied: "Replied",
  follow_up_today: "Follow up today",
  resolved: "Resolved",
  not_interested: "Not interested",
};

function whatsappNumber(phone: string) {
  let digits = phone.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  else if (digits.startsWith("0")) digits = `44${digits.slice(1)}`;
  return digits;
}

export function CancelledOrderFollowups({ orders, today }: { orders: FollowupOrder[]; today: string }) {
  const [search, setSearch] = useState("");
  const visibleOrders = useMemo(() => {
    const query = search.trim().toLowerCase();
    return [...orders]
      .filter((order) => !query || [order.customerName, order.phoneNumber, order.postcode, order.orderDetails, String(order.id)].some((value) => value.toLowerCase().includes(query)))
      .sort((a, b) => {
        const aDue = a.nextFollowUpDate && a.nextFollowUpDate <= today ? 0 : 1;
        const bDue = b.nextFollowUpDate && b.nextFollowUpDate <= today ? 0 : 1;
        return aDue - bDue || (a.nextFollowUpDate ?? "9999-12-31").localeCompare(b.nextFollowUpDate ?? "9999-12-31") || a.id - b.id;
      });
  }, [orders, search, today]);

  return (
    <Panel title={`Cancelled Order Follow-ups (${orders.length})`} subtitle="Find cancelled orders, open a prefilled WhatsApp message, and track the next follow-up.">
      <label className="mb-4 block max-w-md text-sm font-medium text-slate-700">
        Search cancelled orders
        <input className={`${inputClass} mt-1.5`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Customer, phone, postcode, order details, or ID" />
      </label>
      {visibleOrders.length === 0 ? <p className="py-6 text-center text-sm text-slate-500">{orders.length ? "No cancelled orders match your search." : "No cancelled orders to follow up."}</p> : (
        <div className="overflow-x-auto">
          <table className="min-w-[1120px] text-sm">
            <thead className="text-left text-slate-500"><tr>
              <th className="pb-3 pr-4">Order / Customer</th><th className="pb-3 pr-4">Phone</th><th className="pb-3 pr-4">Order details</th><th className="pb-3 pr-4">Booking / Delivery</th><th className="pb-3 pr-4">WhatsApp</th><th className="pb-3 pr-4">Follow-up</th><th className="pb-3">Next date / Note</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100">{visibleOrders.map((order) => {
              const number = whatsappNumber(order.phoneNumber);
              const message = "Hey, hope you’re doing well! We got your number from the furniture company. If you’re looking for any furniture, we’ve got some great New Year offers on right now. Feel free to message us if you’d like to take a look 😊";
              return <tr key={order.id}>
                <td className="py-3 pr-4 align-top"><a className="font-semibold text-slate-900 underline-offset-2 hover:text-amber-700 hover:underline" href={`/dashboard/orders?modal=details&order=${order.id}`}>#{order.id} · {order.customerName}</a><div className="mt-1 text-xs text-slate-500">{order.postcode || "No postcode"}</div></td>
                <td className="py-3 pr-4 align-top">{order.phoneNumber || "—"}</td>
                <td className="max-w-[220px] truncate py-3 pr-4 align-top" title={order.orderDetails}>{order.orderDetails || "—"}</td>
                <td className="py-3 pr-4 align-top">{formatDateDDMMYY(order.bookingDate)}<div className="mt-1 text-xs text-slate-500">Delivery {formatDateDDMMYY(order.deliveryDate)}</div></td>
                <td className="py-3 pr-4 align-top">{number ? <a className={`${primaryButton} inline-flex`} target="_blank" rel="noreferrer" href={`https://wa.me/${number}?text=${encodeURIComponent(message)}`}>WhatsApp</a> : <span className="text-xs text-slate-500">No phone number</span>}</td>
                <td className="py-3 pr-4 align-top"><form action={saveCancelledOrderFollowupAction} className="grid min-w-44 gap-2"><input type="hidden" name="orderId" value={order.id} /><input type="hidden" name="nextFollowUpDate" value={order.nextFollowUpDate ?? ""} /><input type="hidden" name="followUpNote" value={order.followUpNote} /><select className={inputClass} name="followUpStatus" defaultValue={order.followUpStatus}>{Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><span className="text-xs text-slate-500">{order.historyCount} history {order.historyCount === 1 ? "entry" : "entries"}</span><button className={`${primaryButton} justify-center`} type="submit">Save status</button></form></td>
                <td className="py-3 align-top"><form action={saveCancelledOrderFollowupAction} className="grid min-w-52 gap-2"><input type="hidden" name="orderId" value={order.id} /><input type="hidden" name="followUpStatus" value={order.followUpStatus} /><input className={inputClass} name="nextFollowUpDate" type="date" defaultValue={order.nextFollowUpDate ?? ""} /><textarea className={inputClass} name="followUpNote" defaultValue={order.followUpNote} placeholder="Follow-up note" rows={2} /><button className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50" type="submit">Save follow-up</button></form></td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
