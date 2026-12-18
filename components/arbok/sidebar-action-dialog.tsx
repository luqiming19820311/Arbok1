"use client";

import { Button } from "@ui-sdk/react/button";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { Input } from "@ui-sdk/react/input";
import { XIcon } from "lucide-react";
import { useState } from "react";

export type SidebarActionDialogState =
  | { mode: "rename-sub"; subId: string; currentName: string }
  | { mode: "new-folder-move"; subId: string; subName: string }
  | { mode: "rename-folder"; folderId: string; currentName: string };

interface SidebarActionDialogProps {
  state: SidebarActionDialogState | null;
  onClose: () => void;
  onConfirm: (state: SidebarActionDialogState, value: string) => void | Promise<void>;
}

function getDialogMeta(state: SidebarActionDialogState) {
  if (state.mode === "rename-sub") {
    return {
      key: `rename-sub:${state.subId}:${state.currentName}`,
      title: "重命名频道",
      description: `修改订阅频道「${state.currentName}」的显示名称。`,
      inputLabel: "频道名称",
      placeholder: "输入新的频道名称",
      submitLabel: "保存",
      initialValue: state.currentName,
    };
  }
  if (state.mode === "new-folder-move") {
    return {
      key: `new-folder-move:${state.subId}`,
      title: "新建分组并移入",
      description: `创建一个新分组，并将「${state.subName}」立即移入其中。`,
      inputLabel: "新分组名称",
      placeholder: "输入分组名称，如：AI Builder x、播客类",
      submitLabel: "创建并移入",
      initialValue: "",
    };
  }
  return {
    key: `rename-folder:${state.folderId}:${state.currentName}`,
    title: "重命名分组",
    description: `修改订阅分组「${state.currentName}」的名称。`,
    inputLabel: "分组名称",
    placeholder: "输入新的分组名称",
    submitLabel: "保存",
    initialValue: state.currentName,
  };
}

function SidebarActionForm({
  state,
  onClose,
  onConfirm,
}: {
  state: SidebarActionDialogState;
  onClose: () => void;
  onConfirm: (state: SidebarActionDialogState, value: string) => void | Promise<void>;
}) {
  const meta = getDialogMeta(state);
  const [draft, setDraft] = useState(meta.initialValue);
  const trimmed = draft.trim();

  async function handleSubmit() {
    if (!trimmed) return;
    await onConfirm(state, trimmed);
    onClose();
  }

  return (
    <div className="flex flex-col">
      <div className="flex items-start justify-between gap-3 border-b border-[var(--ui-border)] px-5 py-4">
        <div className="min-w-0">
          <DialogTitle className="text-[15px] font-semibold text-[var(--ui-foreground)]">
            {meta.title}
          </DialogTitle>
          <DialogDescription className="mt-1 text-xs leading-relaxed text-[var(--ui-muted-foreground)]">
            {meta.description}
          </DialogDescription>
        </div>
        <DialogClose
          aria-label="关闭弹窗"
          className="size-7 shrink-0 border-transparent bg-transparent p-0 text-[var(--ui-muted-foreground)] hover:text-[var(--ui-foreground)]"
        >
          <XIcon className="size-4" aria-hidden="true" />
        </DialogClose>
      </div>

      <div className="px-5 py-4">
        <Input
          autoFocus
          aria-label={meta.inputLabel}
          value={draft}
          onValueChange={setDraft}
          placeholder={meta.placeholder}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void handleSubmit();
            }
          }}
        />
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-[var(--ui-border)] bg-[var(--arbok-surface)] px-5 py-3">
        <Button onClick={onClose}>取消</Button>
        <Button
          data-variant="solid"
          disabled={!trimmed}
          onClick={() => void handleSubmit()}
        >
          {meta.submitLabel}
        </Button>
      </div>
    </div>
  );
}

export function SidebarActionDialog({
  state,
  onClose,
  onConfirm,
}: SidebarActionDialogProps) {
  return (
    <Dialog
      open={Boolean(state)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogBackdrop />
      <DialogContent className="arbok-dialog-standard">
        {state && (
          <SidebarActionForm
            key={getDialogMeta(state).key}
            state={state}
            onClose={onClose}
            onConfirm={onConfirm}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
