import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireBroadcastsAccess } from "@/app/actions/broadcasts";
import { SmsSettingsForm } from "@/components/broadcasts/sms-settings-form";
import { Button } from "@/components/ui/button";
import { isSmsSecretsKeyConfigured } from "@/lib/sms/secrets";
import {
  fetchOrganizationSmsSettings,
  getSharedSailupConfig,
  toSmsSettingsView,
  type SmsSettingsView,
} from "@/lib/sms/settings";

export default async function SmsSettingsPage() {
  const { session } = await requireBroadcastsAccess();

  let settings: SmsSettingsView | null = null;
  let loadError: string | null = null;

  try {
    settings = toSmsSettingsView(
      await fetchOrganizationSmsSettings(session.telepastor.organization_id),
    );
  } catch (error) {
    console.error("Failed to load SMS settings", error);
    loadError =
      "SMS settings could not be loaded. Make sure migration 20240827000044_organization_sms_settings.sql has been applied.";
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
          SMS settings
        </h2>
        <p className="text-sm text-muted-foreground">
          Connect your Sailup account. Broadcasts and alerts are sent from the
          sender ID below.
        </p>
      </div>

      {loadError ? (
        <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {loadError}
        </p>
      ) : settings ? (
        <SmsSettingsForm
          settings={settings}
          secretsKeyConfigured={isSmsSecretsKeyConfigured()}
          sharedAccount={(() => {
            const shared = getSharedSailupConfig();
            return shared
              ? { available: true, senderId: shared.senderId }
              : { available: false, senderId: null };
          })()}
        />
      ) : null}
    </div>
  );
}
