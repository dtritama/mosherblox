CREATE TABLE "delivery_parts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"delivery_id" uuid NOT NULL,
	"sender_account_id" uuid,
	"agent_id" uuid,
	"amount" integer NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	CONSTRAINT "delivery_parts_amount_check" CHECK ("delivery_parts"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "sent_amount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "part_amount" integer;--> statement-breakpoint
ALTER TABLE "delivery_parts" ADD CONSTRAINT "delivery_parts_delivery_id_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."deliveries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_parts" ADD CONSTRAINT "delivery_parts_sender_account_id_sender_accounts_id_fk" FOREIGN KEY ("sender_account_id") REFERENCES "public"."sender_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_parts" ADD CONSTRAINT "delivery_parts_agent_id_delivery_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."delivery_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_parts_delivery_idx" ON "delivery_parts" USING btree ("delivery_id");--> statement-breakpoint
CREATE INDEX "delivery_parts_sender_idx" ON "delivery_parts" USING btree ("sender_account_id","sent_at");--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_sent_amount_check" CHECK ("deliveries"."sent_amount" >= 0 and "deliveries"."sent_amount" <= "deliveries"."amount");--> statement-breakpoint
-- Sends from before this table: one part each. (Jobs an admin marked sent without the bot tapping Send don't count.)
INSERT INTO "delivery_parts" ("delivery_id", "sender_account_id", "agent_id", "amount", "sent_at") SELECT "id", "sender_account_id", "agent_id", "amount", "sending_at" FROM "deliveries" WHERE "status" = 'sent' AND "sending_at" IS NOT NULL AND NOT "dry_run";--> statement-breakpoint
UPDATE "deliveries" SET "sent_amount" = "amount" WHERE "status" = 'sent';--> statement-breakpoint
UPDATE "deliveries" SET "part_amount" = "amount" WHERE "status" IN ('claimed', 'sending', 'needs_check');
