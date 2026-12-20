type Row = Record<string, string | number | null>;
type Branch = { id: string; name: string; code: string };
const key = (v: unknown) =>
  String(v ?? '')
    .trim()
    .toLowerCase()
    .replace(/i\u0307/g, 'i')
    .replace(/[ _-]+/g, ' ');
const roles: Record<string, string> = {
  'company admin': 'company_admin',
  'şirkət admini': 'company_admin',
  'branch manager': 'branch_manager',
  'filial müdiri': 'branch_manager',
  'filial meneceri': 'branch_manager',
  'branch employee': 'branch_employee',
  'filial işçisi': 'branch_employee',
  işçi: 'branch_employee',
  viewer: 'viewer',
  izləyici: 'viewer',
};
export function staffRow(row: Row, branches: Branch[], viewers: boolean, fallback?: string) {
  const values = new Map(Object.entries(row).map(([k, v]) => [key(k), String(v ?? '').trim()]));
  const email = (
    values.get('email') ||
    values.get('e mail') ||
    values.get('elektron poçt') ||
    ''
  ).toLowerCase();
  const role = viewers ? 'viewer' : roles[key(values.get('vəzifə') || values.get('role'))];
  if (!role || typeof role !== 'string') throw new Error('Vəzifə tanınmadı');
  const label = key(values.get('filial') || values.get('branch') || values.get('branch code'));
  const matches = branches.filter((b) =>
    label ? [key(b.name), key(b.code)].includes(label) : b.id === fallback,
  );
  if (!['company_admin', 'viewer'].includes(role) && matches.length !== 1)
    throw new Error('Filialı dəqiqləşdirin');
  const fullName =
    [values.get('ad') || values.get('first name'), values.get('soyad') || values.get('last name')]
      .filter(Boolean)
      .join(' ') ||
    values.get('full name') ||
    values.get('ad soyad') ||
    email
      .split('@')[0]
      .split('+')[0]
      .split(/[._-]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toLocaleUpperCase('az') + w.slice(1))
      .join(' ');
  return {
    email,
    fullName,
    role,
    branchId: ['company_admin', 'viewer'].includes(role) ? null : matches[0].id,
  };
}
