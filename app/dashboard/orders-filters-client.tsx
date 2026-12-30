"use client";

import type { ReactNode } from "react";
import type { QuickDatePreset } from "@/lib/quick-date-range";
import type { OrdersDateField } from "@/lib/orders";
import { OrdersDateFieldFilter } from "@/app/dashboard/orders-date-field-filter";
import { OrdersFilterNavigation, OrdersFilterResults } from "@/app/dashboard/orders-filter-navigation";
import { QuickDateFilter } from "@/app/dashboard/quick-date-filter";

export function OrdersFiltersClient({
  initialPreset,
  initialFrom,
  initialTo,
  dateField,
  showDateField = true,
  activeKey,
  children,
}: {
  initialPreset: QuickDatePreset;
  initialFrom?: string;
  initialTo?: string;
  dateField: OrdersDateField;
  showDateField?: boolean;
  activeKey: string;
  children: ReactNode;
}) {
  return (
    <OrdersFilterNavigation activeKey={activeKey}>
      <QuickDateFilter
        initialPreset={initialPreset}
        initialFrom={initialFrom}
        initialTo={initialTo}
        extraFilter={showDateField ? <OrdersDateFieldFilter value={dateField} /> : undefined}
      />
      <OrdersFilterResults>{children}</OrdersFilterResults>
    </OrdersFilterNavigation>
  );
}
