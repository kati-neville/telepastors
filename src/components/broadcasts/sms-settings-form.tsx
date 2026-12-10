"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Loader2, PlugZap, Save } from "lucide-react";
import { toast } from "sonner";
import {
  checkSailupConnectionAction,
  removeSmsApiKeyAction,
  saveSmsSettingsAction,
  type SailupConnectionCheck,
} from "@/app/actions/sms-settings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { Switch } from "@/components/ui/switch";
import type { SmsSettingsView } from "@/lib/sms/settings";

type SmsSettingsFormProps = {
  settings: SmsSettingsView;
  secretsKeyConfigured: boolean;
  /** Shared Sailup account from the server env (SAILUP_API_KEY). */
  sharedAccount: { available: boolean; senderId: string | null };
};

const DEFAULT_SENDER_ID = "Telepastors";

const SENDER_STATUS_LABELS: Record<string, string> = {
  active: "Approved",
  pending: "Awaiting approval",
  rejected: "Rejected",
  inactive: "Inactive",
};

function SenderStatusBadge({ status }: { status: string | null }) {
  if (!status) {
    return <Badge variant="destructive">Not registered</Badge>;
  }
  if (status === "active") {
    return <Badge>{SENDER_STATUS_LABELS.active}</Badge>;
  }
  if (status === "rejected" || status === "inactive") {
    return (
      <Badge variant="destructive">{SENDER_STATUS_LABELS[status]}</Badge>
    );
  }
  return (
    <Badge variant="secondary">{SENDER_STATUS_LABELS[status] ?? status}</Badge>
  );
}

export function SmsSettingsForm({
  settings,
  secretsKeyConfigured,
  sharedAccount,
}: SmsSettingsFormProps) {
  const router = useRouter();
  const usingSharedKey = !settings.hasApiKey && sharedAccount.available;
  const canCheckConnection = settings.hasApiKey || sharedAccount.available;
  const [senderId, setSenderId] = useState(
    settings.senderId ?? sharedAccount.senderId ?? DEFAULT_SENDER_ID,
  );
  const [apiKey, setApiKey] = useState("");
  const [testMode, setTestMode] = useState(settings.testMode);
  const [connection, setConnection] = useState<SailupConnectionCheck | null>(
    null,
  );
  const [isSaving, startSaving] = useTransition();
  const [isChecking, startChecking] = useTransition();
  const [isRemoving, startRemoving] = useTransition();

  const handleRemoveKey = () => {
    startRemoving(async () => {
      const result = await removeSmsApiKeyAction();
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("Saved key removed. Using the shared account.");
      setConnection(null);
      router.refresh();
    });
  };

  const handleSave = () => {
    startSaving(async () => {
      const result = await saveSmsSettingsAction({ senderId, apiKey, testMode });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("SMS settings saved");
      setApiKey("");
      setConnection(null);
      router.refresh();
    });
  };

  const handleCheck = () => {
    startChecking(async () => {
      const result = await checkSailupConnectionAction();
      if (!result.success) {
        setConnection(null);
        toast.error(result.error);
        return;
      }
      setConnection(result.data ?? null);
    });
  };

  const liveWithoutApproval =
    !testMode &&
    connection !== null &&
    connection.configuredSenderStatus !== "active";

  return (
    <div className="space-y-6">
      {!secretsKeyConfigured ? (
        <div className="flex items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
          <div className="text-amber-900 dark:text-amber-100">
            <p className="font-medium">Server encryption key missing</p>
            <p className="mt-1 text-amber-800/90 dark:text-amber-200/90">
              The server needs <code>SMS_SECRETS_KEY</code> set before an API
              key can be saved. Generate one with{" "}
              <code>openssl rand -base64 32</code> and add it to the server
              environment.
            </p>
          </div>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Sailup account</CardTitle>
          <CardDescription>
            The API key is stored encrypted and is never shown again after you
            save it.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="sms-sender-id">Sender ID</Label>
            <Input
              id="sms-sender-id"
              value={senderId}
              maxLength={11}
              onChange={(event) => setSenderId(event.target.value)}
              disabled={isSaving}
              className="max-w-xs"
            />
            <p className="text-xs text-muted-foreground">
              The name recipients see. It must match a sender ID approved in
              your Sailup project: letters, numbers and spaces, up to 11
              characters.
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="sms-api-key">API key</Label>
            <PasswordInput
              id="sms-api-key"
              value={apiKey}
              autoComplete="off"
              placeholder={
                settings.hasApiKey
                  ? `Saved key ending in ${settings.apiKeyLast4 ?? "····"}`
                  : usingSharedKey
                    ? "Using the shared account"
                    : "Paste your Sailup API key"
              }
              onChange={(event) => setApiKey(event.target.value)}
              disabled={isSaving || !secretsKeyConfigured}
              className="max-w-md"
            />
            {settings.hasApiKey && sharedAccount.available ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleRemoveKey}
                disabled={isRemoving || isSaving}
              >
                {isRemoving ? <Loader2 className="animate-spin" /> : null}
                Remove saved key and use the shared account
              </Button>
            ) : null}
            <p className="text-xs text-muted-foreground">
              {settings.hasApiKey
                ? "Leave empty to keep the saved key."
                : usingSharedKey
                  ? "This organization uses the shared Sailup account set on the server. Paste a key only to use its own account instead."
                  : "Create a key under API keys in your Sailup project."}
            </p>
          </div>

          <div className="flex items-start justify-between gap-4 rounded-lg border p-4">
            <div className="space-y-1">
              <Label htmlFor="sms-test-mode">Test mode</Label>
              <p className="text-sm text-muted-foreground">
                Messages are recorded in the app but not sent, and no Sailup
                credits are used. Turn this off once your sender ID is approved
                and you have credits.
              </p>
            </div>
            <Switch
              id="sms-test-mode"
              checked={testMode}
              onCheckedChange={setTestMode}
              disabled={isSaving}
            />
          </div>

          <div className="flex justify-end">
            <Button type="button" onClick={handleSave} disabled={isSaving}>
              {isSaving ? <Loader2 className="animate-spin" /> : <Save />}
              Save settings
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Connection</CardTitle>
          <CardDescription>
            Checks the saved API key with Sailup, and shows your credit balance
            and whether the sender ID is approved.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Button
            type="button"
            variant="outline"
            onClick={handleCheck}
            disabled={isChecking || !canCheckConnection}
          >
            {isChecking ? <Loader2 className="animate-spin" /> : <PlugZap />}
            Check connection
          </Button>
          {!canCheckConnection ? (
            <p className="text-sm text-muted-foreground">
              Save an API key to check the connection.
            </p>
          ) : null}

          {connection ? (
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div className="rounded-lg border p-3">
                <dt className="text-muted-foreground">
                  SMS credits
                  {connection.usingSharedKey ? " (shared account)" : ""}
                </dt>
                <dd className="mt-1 text-2xl font-semibold tabular-nums">
                  {connection.balance.toLocaleString()}
                </dd>
              </div>
              <div className="rounded-lg border p-3">
                <dt className="text-muted-foreground">
                  Sender ID{" "}
                  <span className="font-medium text-foreground">
                    {connection.configuredSenderId ?? "—"}
                  </span>
                </dt>
                <dd className="mt-2">
                  <SenderStatusBadge status={connection.configuredSenderStatus} />
                </dd>
              </div>
            </dl>
          ) : null}

          {liveWithoutApproval ? (
            <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-900 dark:text-amber-100">
              Test mode is off but the sender ID isn&apos;t approved yet, so
              Sailup will refuse to send. Turn test mode back on until it&apos;s
              approved.
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
