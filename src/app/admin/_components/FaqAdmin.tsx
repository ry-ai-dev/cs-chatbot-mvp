"use client";

import { useState } from "react";
import type { FaqRow, FaqCategory } from "@/lib/types";
import { createFaq, updateFaq, type FaqUpsertInput } from "../_lib/operator-api";

const CATEGORIES: FaqCategory[] = ["在庫", "配送", "返品", "商品質問", "その他"];

const CONFIRM_SAVE_MESSAGE = "保存するとすぐAIの回答に反映されます。よろしいですか？";

type FormState = {
  category: FaqCategory;
  question: string;
  answer: string;
  isActive: boolean;
};

const EMPTY_FORM: FormState = {
  category: "在庫",
  question: "",
  answer: "",
  isActive: true,
};

export default function FaqAdmin({ initialFaqs }: { initialFaqs: FaqRow[] }) {
  const [faqs, setFaqs] = useState<FaqRow[]>(initialFaqs);
  const [editingId, setEditingId] = useState<number | "new" | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const isEditing = editingId !== null;

  function startCreate() {
    setEditingId("new");
    setForm(EMPTY_FORM);
    setErrorMessage(null);
    setSuccessMessage(null);
  }

  function startEdit(faq: FaqRow) {
    setEditingId(faq.id);
    setForm({
      category: faq.category as FaqCategory,
      question: faq.question,
      answer: faq.answer,
      isActive: faq.is_active,
    });
    setErrorMessage(null);
    setSuccessMessage(null);
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(EMPTY_FORM);
  }

  function upsertFaqInList(saved: FaqRow) {
    setFaqs((prev) => {
      const exists = prev.some((f) => f.id === saved.id);
      const next = exists ? prev.map((f) => (f.id === saved.id ? saved : f)) : [...prev, saved];
      return next.sort((a, b) => a.id - b.id);
    });
  }

  async function handleSave() {
    if (editingId === null) return;
    if (!window.confirm(CONFIRM_SAVE_MESSAGE)) return;

    setSaving(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    const input: FaqUpsertInput = {
      category: form.category,
      question: form.question,
      answer: form.answer,
      isActive: form.isActive,
    };

    const result = editingId === "new" ? await createFaq(input) : await updateFaq(editingId, input);
    setSaving(false);

    if (!result.ok) {
      setErrorMessage(`保存に失敗しました(${result.error.code}): ${result.error.message}`);
      return;
    }

    upsertFaqInList(result.data.faq);
    setSuccessMessage(editingId === "new" ? "FAQを追加しました。" : "FAQを更新しました。");
    setEditingId(null);
    setForm(EMPTY_FORM);
  }

  async function handleToggleActive(faq: FaqRow) {
    const nextIsActive = !faq.is_active;
    const confirmMessage = nextIsActive
      ? `このFAQを有効化します。${CONFIRM_SAVE_MESSAGE}`
      : "このFAQを無効化します。無効化するとAIの回答根拠から外れます。よろしいですか？";
    if (!window.confirm(confirmMessage)) return;

    setSaving(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    const result = await updateFaq(faq.id, {
      category: faq.category as FaqCategory,
      question: faq.question,
      answer: faq.answer,
      isActive: nextIsActive,
    });
    setSaving(false);

    if (!result.ok) {
      setErrorMessage(`更新に失敗しました(${result.error.code}): ${result.error.message}`);
      return;
    }

    upsertFaqInList(result.data.faq);
    setSuccessMessage(nextIsActive ? "FAQを有効化しました。" : "FAQを無効化しました。");
  }

  return (
    <div>
      <div className="admin-conv-header">
        <strong>FAQ管理</strong>
        {!isEditing && (
          <button type="button" className="admin-button" onClick={startCreate}>
            新規追加
          </button>
        )}
      </div>

      {errorMessage && <p className="admin-message error">{errorMessage}</p>}
      {successMessage && <p className="admin-message success">{successMessage}</p>}

      {isEditing && (
        <div className="admin-faq-form">
          <div className="admin-field">
            <label>カテゴリ</label>
            <select
              value={form.category}
              onChange={(e) => setForm((f) => ({ ...f, category: e.target.value as FaqCategory }))}
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div className="admin-field">
            <label>質問(200文字以内)</label>
            <textarea
              value={form.question}
              onChange={(e) => setForm((f) => ({ ...f, question: e.target.value }))}
              maxLength={200}
            />
          </div>
          <div className="admin-field">
            <label>回答(1000文字以内)</label>
            <textarea
              value={form.answer}
              onChange={(e) => setForm((f) => ({ ...f, answer: e.target.value }))}
              maxLength={1000}
            />
          </div>
          <div className="admin-field">
            <label>
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))}
              />{" "}
              有効(AIの回答に使う)
            </label>
          </div>
          <div className="admin-conv-header-actions">
            <button
              type="button"
              className="admin-button"
              onClick={handleSave}
              disabled={saving || form.question.trim().length === 0 || form.answer.trim().length === 0}
            >
              {saving ? "保存中..." : "保存する"}
            </button>
            <button type="button" className="admin-button secondary" onClick={cancelEdit} disabled={saving}>
              キャンセル
            </button>
          </div>
        </div>
      )}

      {faqs.length === 0 && <p className="admin-empty">FAQはまだありません。</p>}

      <ul className="admin-faq-list">
        {faqs.map((faq) => (
          <li key={faq.id} className={`admin-faq-item${faq.is_active ? "" : " inactive"}`}>
            <div className="admin-faq-item-main">
              <span className="admin-badge">{faq.category}</span>{" "}
              <span className={`admin-badge ${faq.is_active ? "mine" : "closed"}`}>
                {faq.is_active ? "有効" : "無効"}
              </span>
              <div className="admin-faq-question">
                [FAQ{faq.id}] {faq.question}
              </div>
            </div>
            <div className="admin-conv-header-actions">
              <button
                type="button"
                className="admin-button secondary"
                onClick={() => startEdit(faq)}
                disabled={isEditing || saving}
              >
                編集
              </button>
              <button
                type="button"
                className="admin-button secondary"
                onClick={() => handleToggleActive(faq)}
                disabled={isEditing || saving}
              >
                {faq.is_active ? "無効化" : "有効化"}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
