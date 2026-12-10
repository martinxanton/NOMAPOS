export type RoleKey = 'owner' | 'admin' | 'operator' | 'viewer' | 'custom';

export type PermissionCode =
  | 'dashboard.view'
  | 'reports.sensitive.view'
  | 'products.read'
  | 'products.write'
  | 'products.taxonomy.manage'
  | 'inventory.read'
  | 'inventory.adjust'
  | 'inventory.transfer'
  | 'purchases.read'
  | 'purchases.write'
  | 'shipments.write'
  | 'receipts.write'
  | 'receipts.discrepancies'
  | 'customers.read'
  | 'customers.write'
  | 'orders.read'
  | 'orders.create'
  | 'orders.payment.record'
  | 'orders.reschedule_cancel'
  | 'orders.prepare'
  | 'orders.deliver'
  | 'sales.read'
  | 'returns.create'
  | 'refunds.authorize'
  | 'cash.read'
  | 'expenses.write'
  | 'capital.manage'
  | 'supplier_payments.write'
  | 'cash.close'
  | 'team.users.manage'
  | 'team.roles.manage'
  | 'audit.read'
  | 'settings.manage'
  | 'notifications.read';

export interface BusinessContext {
  business_id: string;
  business_name: string;
  currency_code: string;
  timezone: string;
  membership_id: string;
  membership_status: string;
  role_id: string | null;
  role_key: RoleKey | null;
  role_name: string | null;
  permission_codes: PermissionCode[];
}

export interface Profile {
  id: string;
  dni: string | null;
  display_name: string;
  phone: string | null;
  is_active: boolean;
}
