/** The workspace timezone (issue #435 §1), in Settings > General. */
import { Clock } from "lucide-react";
import { Form, useNavigation } from "react-router";

import { accentText } from "~/components/shell";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Label } from "~/components/ui/label";
import { SELECT_CLASS } from "~/components/value/select-class";
import type { WorkspaceTimezone } from "~/value/timezone.server";

export function TimezoneCard({
  timezone: { timeZone, isSet },
  timeZones,
  canManage,
}: {
  timezone: WorkspaceTimezone;
  timeZones: string[];
  canManage: boolean;
}) {
  const navigation = useNavigation();
  const saving = navigation.formData?.get("intent") === "set-timezone";
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Clock className={`size-4 ${accentText.cyan}`} aria-hidden />
          Timezone
        </CardTitle>
        <CardDescription>
          Every month, week and date on the org chart and value dashboards uses it. Changing it
          moves past events between days and periods.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {canManage ? (
          <Form method="post" className="flex max-w-xl items-end gap-2">
            <input type="hidden" name="intent" value="set-timezone" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Label htmlFor="timezone">Workspace timezone</Label>
              <select
                id="timezone"
                name="timezone"
                required
                defaultValue={isSet ? timeZone : ""}
                className={SELECT_CLASS}
              >
                {!isSet && (
                  <option value="" disabled>
                    Not set (using UTC)
                  </option>
                )}
                {timeZones.map((zone) => (
                  <option key={zone} value={zone}>
                    {zone.replaceAll("_", " ")}
                  </option>
                ))}
              </select>
            </div>
            <Button type="submit" disabled={saving} className="max-sm:min-h-11">
              {saving ? "Saving..." : "Save"}
            </Button>
          </Form>
        ) : (
          <p className="text-sm">{isSet ? timeZone : "Not set (using UTC)"}</p>
        )}
      </CardContent>
    </Card>
  );
}
