CREATE TABLE "order_logins" (
	"order_id" text PRIMARY KEY NOT NULL,
	"data" text NOT NULL,
	"image_file" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "order_logins" ADD CONSTRAINT "order_logins_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;