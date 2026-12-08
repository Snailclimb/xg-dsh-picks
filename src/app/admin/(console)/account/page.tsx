import { AdminPageHead } from "@/components/admin/chrome";
import { ChangePasswordForm } from "@/components/admin/users";
import { adminPageIdentity } from "@/server/admin/page";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  return (
    <>
      <AdminPageHead title="修改密码" subtitle="管理员与编辑都可以修改自己的密码" />
      <ChangePasswordForm />
      <p className="admin-meta admin-mt">更新密码会撤销该账号的全部后台会话，包括当前页面，并需要重新登录。</p>
    </>
  );
}
