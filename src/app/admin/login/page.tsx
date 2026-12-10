import { Suspense } from "react";
import LoginForm from "../_components/LoginForm";

export default function AdminLoginPage() {
  return (
    <div className="admin-login">
      <Suspense fallback={<div className="admin-login-card" />}>
        <LoginForm />
      </Suspense>
    </div>
  );
}
