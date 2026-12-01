-- Several Roblox accounts in one checkout: orders of a group share one payment (group_total).
-- The new unique index counts a group's amount once (on the lead); created before the old one is
-- dropped, so unpaid totals stay unique the whole time.
ALTER TABLE "orders" ADD COLUMN "group_id" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "group_total" integer;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_pending_pay_unique" ON "orders" USING btree (coalesce("group_total", "total")) WHERE "orders"."status" = 'pending' AND ("orders"."group_id" IS NULL OR "orders"."group_id" = "orders"."id");--> statement-breakpoint
DROP INDEX "orders_pending_total_unique";--> statement-breakpoint
CREATE INDEX "orders_group_idx" ON "orders" USING btree ("group_id");
