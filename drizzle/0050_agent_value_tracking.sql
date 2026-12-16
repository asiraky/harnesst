CREATE TABLE "agent_events" (
	"id" varchar(12) PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"agent_id" varchar(12),
	"external_agent_id" varchar(12),
	"subject_id" varchar(12) GENERATED ALWAYS AS (coalesce(agent_id, external_agent_id)) STORED,
	"key" text NOT NULL,
	"event" text NOT NULL,
	"status" text NOT NULL,
	"quantity" numeric NOT NULL,
	"revenue" numeric,
	"token_cost" numeric,
	"occurred_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"environment" text,
	"live" boolean NOT NULL,
	"expected_event" text,
	"track_value" boolean NOT NULL,
	"unit" text NOT NULL,
	"minutes_per_unit" numeric NOT NULL,
	"hourly_cost" numeric NOT NULL,
	"revenue_per_unit" numeric NOT NULL,
	"value_basis" text NOT NULL,
	"efficiency_minutes" numeric NOT NULL,
	"efficiency_value" numeric NOT NULL,
	"revenue_value" numeric NOT NULL,
	"reporting_line" text[] DEFAULT '{}'::text[] NOT NULL,
	CONSTRAINT "agent_events_subject_ck" CHECK (num_nonnulls("agent_events"."agent_id", "agent_events"."external_agent_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "agent_reporting_lines" (
	"id" varchar(12) PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"agent_id" varchar(12),
	"external_agent_id" varchar(12),
	"subject_id" varchar(12) GENERATED ALWAYS AS (coalesce(agent_id, external_agent_id)) STORED,
	"line" text[] NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "agent_reporting_lines_subject_ck" CHECK (num_nonnulls("agent_reporting_lines"."agent_id", "agent_reporting_lines"."external_agent_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "agent_value_settings" (
	"id" varchar(12) PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"agent_id" varchar(12),
	"external_agent_id" varchar(12),
	"subject_id" varchar(12) GENERATED ALWAYS AS (coalesce(agent_id, external_agent_id)) STORED,
	"track_value" boolean DEFAULT true NOT NULL,
	"event_name" text,
	"unit" text DEFAULT 'unit' NOT NULL,
	"minutes_per_unit" numeric DEFAULT 0 NOT NULL,
	"hourly_cost" numeric DEFAULT 0 NOT NULL,
	"revenue_per_unit" numeric DEFAULT 0 NOT NULL,
	"value_basis" text DEFAULT 'estimated' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_value_settings_subject_ck" CHECK (num_nonnulls("agent_value_settings"."agent_id", "agent_value_settings"."external_agent_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "external_agent_keys" (
	"id" varchar(12) PRIMARY KEY NOT NULL,
	"external_agent_id" varchar(12) NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "external_agent_keys_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "external_agents" (
	"id" varchar(12) PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"software" text NOT NULL,
	"role" text,
	"cadence" text DEFAULT 'none' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "org_nodes" (
	"id" varchar(12) PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"parent_id" varchar(12),
	"kind" text NOT NULL,
	"agent_id" varchar(12),
	"external_agent_id" varchar(12),
	"subject_id" varchar(12) GENERATED ALWAYS AS (coalesce(agent_id, external_agent_id)) STORED,
	"name" text,
	"title" text,
	"initials" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_nodes_kind_ck" CHECK (case when "org_nodes"."kind" = 'agent'
        then num_nonnulls("org_nodes"."agent_id", "org_nodes"."external_agent_id") = 1 and "org_nodes"."parent_id" is not null
        else num_nonnulls("org_nodes"."agent_id", "org_nodes"."external_agent_id") = 0 and "org_nodes"."name" is not null end)
);
--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "timezone" text;--> statement-breakpoint
ALTER TABLE "agent_events" ADD CONSTRAINT "agent_events_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_events" ADD CONSTRAINT "agent_events_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_events" ADD CONSTRAINT "agent_events_external_agent_id_external_agents_id_fk" FOREIGN KEY ("external_agent_id") REFERENCES "public"."external_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_reporting_lines" ADD CONSTRAINT "agent_reporting_lines_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_reporting_lines" ADD CONSTRAINT "agent_reporting_lines_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_reporting_lines" ADD CONSTRAINT "agent_reporting_lines_external_agent_id_external_agents_id_fk" FOREIGN KEY ("external_agent_id") REFERENCES "public"."external_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_value_settings" ADD CONSTRAINT "agent_value_settings_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_value_settings" ADD CONSTRAINT "agent_value_settings_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_value_settings" ADD CONSTRAINT "agent_value_settings_external_agent_id_external_agents_id_fk" FOREIGN KEY ("external_agent_id") REFERENCES "public"."external_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_agent_keys" ADD CONSTRAINT "external_agent_keys_external_agent_id_external_agents_id_fk" FOREIGN KEY ("external_agent_id") REFERENCES "public"."external_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_agents" ADD CONSTRAINT "external_agents_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_nodes" ADD CONSTRAINT "org_nodes_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_nodes" ADD CONSTRAINT "org_nodes_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_nodes" ADD CONSTRAINT "org_nodes_external_agent_id_external_agents_id_fk" FOREIGN KEY ("external_agent_id") REFERENCES "public"."external_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_nodes" ADD CONSTRAINT "org_nodes_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."org_nodes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_events_subject_key_uq" ON "agent_events" USING btree ("subject_id","live","key");--> statement-breakpoint
CREATE INDEX "agent_events_subject_occurred_idx" ON "agent_events" USING btree ("subject_id","occurred_at");--> statement-breakpoint
CREATE INDEX "agent_events_org_occurred_idx" ON "agent_events" USING btree ("org_id","occurred_at");--> statement-breakpoint
CREATE INDEX "agent_events_reporting_line_idx" ON "agent_events" USING gin ("reporting_line");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_reporting_lines_open_uq" ON "agent_reporting_lines" USING btree ("subject_id") WHERE "agent_reporting_lines"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "agent_reporting_lines_org_idx" ON "agent_reporting_lines" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_value_settings_subject_uq" ON "agent_value_settings" USING btree ("subject_id");--> statement-breakpoint
CREATE UNIQUE INDEX "external_agent_keys_active_uq" ON "external_agent_keys" USING btree ("external_agent_id") WHERE "external_agent_keys"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "external_agents_org_idx" ON "external_agents" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "org_nodes_subject_uq" ON "org_nodes" USING btree ("subject_id");--> statement-breakpoint
CREATE UNIQUE INDEX "org_nodes_root_uq" ON "org_nodes" USING btree ("org_id") WHERE "org_nodes"."parent_id" is null and "org_nodes"."archived_at" is null;--> statement-breakpoint
CREATE INDEX "org_nodes_parent_idx" ON "org_nodes" USING btree ("parent_id");