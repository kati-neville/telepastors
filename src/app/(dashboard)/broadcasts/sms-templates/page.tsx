import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireBroadcastsAccess } from "@/app/actions/broadcasts";
import { SmsTemplatesList } from "@/components/broadcasts/sms-templates-list";
import { Button } from "@/components/ui/button";
import { getCallListUrl } from "@/lib/app-url";
import { fetchSmsTemplates, type SmsTemplateView } from "@/lib/sms/template-store";

export default async function SmsTemplatesPage() {
  const { session } = await requireBroadcastsAccess();

  const callListUrl = await getCallListUrl();
  let templates: SmsTemplateView[] | null = null;
  try {
    templates = await fetchSmsTemplates(session.telepastor.organization_id);
  } catch (error) {
    console.error("Failed to load SMS templates", error);
  }

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2"
          nativeButton={false}
          render={<Link href="/broadcasts" />}
        >
          <ArrowLeft />
          Broadcasts
        </Button>
        <h2 className="font-heading text-2xl font-semibold tracking-tight">
          SMS templates
        </h2>
        <p className="text-sm text-muted-foreground">
          The messages the app sends automatically. Each starts with a default
          you can edit, switch off, or restore.
        </p>
      </div>

      {templates ? (
        <SmsTemplatesList templates={templates} callListUrl={callListUrl} />
      ) : (
        <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          SMS templates could not be loaded. Make sure migration
          20240827000046_sms_templates.sql has been applied.
        </p>
      )}
    </div>
  );
}
