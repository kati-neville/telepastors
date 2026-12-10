"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Pencil, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import {
  resetSmsTemplateAction,
  saveSmsTemplateAction,
} from "@/app/actions/sms-templates";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { SmsTemplateView } from "@/lib/sms/template-store";
import {
  countSmsSegments,
  findUnknownPlaceholders,
  renderSmsTemplateSample,
  SMS_TEMPLATE_BODY_MAX,
  SMS_TEMPLATE_DEFINITIONS,
  type SmsTemplateKey,
} from "@/lib/sms/templates";

type SmsTemplatesListProps = {
  templates: SmsTemplateView[];
  /** The real call-list link, so previews show what members will receive. */
  callListUrl: string | null;
};

export function SmsTemplatesList({ templates, callListUrl }: SmsTemplatesListProps) {
  const sampleOverrides = { link: callListUrl };
  const router = useRouter();
  const [editing, setEditing] = useState<SmsTemplateView | null>(null);
  const [togglingKey, setTogglingKey] = useState<SmsTemplateKey | null>(null);
  const [, startToggle] = useTransition();

  const handleToggle = (template: SmsTemplateView, isEnabled: boolean) => {
    setTogglingKey(template.key);
    startToggle(async () => {
      const result = await saveSmsTemplateAction({
        key: template.key,
        body: template.body,
        isEnabled,
      });
      setTogglingKey(null);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(
        `${SMS_TEMPLATE_DEFINITIONS[template.key].name} ${isEnabled ? "turned on" : "turned off"}`,
      );
      router.refresh();
    });
  };

  return (
    <>
      <div className="space-y-4">
        {templates.map((template) => {
          const definition = SMS_TEMPLATE_DEFINITIONS[template.key];
          const sample = renderSmsTemplateSample(
            template.key,
            template.body,
            sampleOverrides,
          );
          const segments = countSmsSegments(sample);

          return (
            <section
              key={template.key}
              className="rounded-xl border bg-card p-5 shadow-sm"
            >
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-heading text-base font-semibold">
                      {definition.name}
                    </h3>
                    {template.isCustomized ? (
                      <Badge variant="secondary">Edited</Badge>
                    ) : (
                      <Badge variant="outline">Default</Badge>
                    )}
                    {!template.isEnabled ? (
                      <Badge variant="destructive">Off</Badge>
                    ) : null}
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {definition.trigger}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  <div className="flex items-center gap-2">
                    <Switch
                      id={`template-enabled-${template.key}`}
                      checked={template.isEnabled}
                      disabled={togglingKey === template.key}
                      onCheckedChange={(checked) => handleToggle(template, checked)}
                    />
                    <Label
                      htmlFor={`template-enabled-${template.key}`}
                      className="text-sm"
                    >
                      {template.isEnabled ? "On" : "Off"}
                    </Label>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setEditing(template)}
                  >
                    <Pencil />
                    Edit
                  </Button>
                </div>
              </div>

              <p className="mt-4 whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-sm">
                {sample}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">
                Example with sample details · {sample.length} characters ·{" "}
                {segments} SMS {segments === 1 ? "unit" : "units"} per message
              </p>
            </section>
          );
        })}
      </div>

      <EditSmsTemplateDialog
        key={editing?.key ?? "none"}
        template={editing}
        sampleOverrides={sampleOverrides}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          router.refresh();
        }}
      />
    </>
  );
}

type EditSmsTemplateDialogProps = {
  template: SmsTemplateView | null;
  sampleOverrides: Record<string, string | null>;
  onClose: () => void;
  onSaved: () => void;
};

function EditSmsTemplateDialog({
  template,
  sampleOverrides,
  onClose,
  onSaved,
}: EditSmsTemplateDialogProps) {
  const [body, setBody] = useState(template?.body ?? "");
  const [isSaving, startSaving] = useTransition();
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  if (!template) {
    return null;
  }

  const definition = SMS_TEMPLATE_DEFINITIONS[template.key];
  const sample = renderSmsTemplateSample(template.key, body, sampleOverrides);
  const segments = countSmsSegments(sample);
  const unknownPlaceholders = findUnknownPlaceholders(template.key, body);
  const isDefaultText = body.trim() === definition.defaultBody;

  const insertPlaceholder = (token: string) => {
    const textarea = textareaRef.current;
    const start = textarea?.selectionStart ?? body.length;
    const end = textarea?.selectionEnd ?? body.length;
    const next = `${body.slice(0, start)}${token}${body.slice(end)}`;
    setBody(next);
    requestAnimationFrame(() => {
      textarea?.focus();
      const caret = start + token.length;
      textarea?.setSelectionRange(caret, caret);
    });
  };

  const handleSave = () => {
    startSaving(async () => {
      const result = isDefaultText
        ? await resetSmsTemplateAction(template.key)
        : await saveSmsTemplateAction({
            key: template.key,
            body,
            isEnabled: template.isEnabled,
          });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`${definition.name} template saved`);
      onSaved();
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isSaving) onClose();
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit: {definition.name}</DialogTitle>
          <DialogDescription>{definition.trigger}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="sms-template-body">Message</Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={isSaving || isDefaultText}
                onClick={() => setBody(definition.defaultBody)}
              >
                <RotateCcw />
                Restore default
              </Button>
            </div>
            <Textarea
              ref={textareaRef}
              id="sms-template-body"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              rows={5}
              maxLength={SMS_TEMPLATE_BODY_MAX}
              disabled={isSaving}
            />
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">Insert:</span>
              {definition.placeholders.map((placeholder) => (
                <Button
                  key={placeholder.token}
                  type="button"
                  variant="outline"
                  size="xs"
                  title={placeholder.description}
                  disabled={isSaving}
                  onClick={() => insertPlaceholder(placeholder.token)}
                >
                  {placeholder.token}
                </Button>
              ))}
            </div>
            <ul className="space-y-0.5 text-xs text-muted-foreground">
              {definition.placeholders.map((placeholder) => (
                <li key={placeholder.token}>
                  <code>{placeholder.token}</code>: {placeholder.description}
                </li>
              ))}
            </ul>
            {unknownPlaceholders.length > 0 ? (
              <p className="text-sm text-destructive">
                {unknownPlaceholders.join(", ")} can&apos;t be used in this
                template.
              </p>
            ) : null}
          </div>

          <div className="space-y-1">
            <p className="text-sm font-medium">Preview</p>
            <p className="whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-sm">
              {sample || " "}
            </p>
            <p className="text-xs text-muted-foreground">
              {sample.length} characters · {segments} SMS{" "}
              {segments === 1 ? "unit" : "units"} per message
              {segments > 1 ? ". Shorter messages cost less." : ""}
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={isSaving}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={
              isSaving || !body.trim() || unknownPlaceholders.length > 0
            }
            onClick={handleSave}
          >
            {isSaving ? <Loader2 className="animate-spin" /> : null}
            Save template
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
