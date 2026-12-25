CREATE TABLE "sender_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sender_groups_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "sender_accounts" ADD COLUMN "group_id" uuid;--> statement-breakpoint
ALTER TABLE "sender_groups" ADD CONSTRAINT "sender_groups_updated_by_admins_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."admins"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sender_accounts" ADD CONSTRAINT "sender_accounts_group_id_sender_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."sender_groups"("id") ON DELETE set null ON UPDATE no action;