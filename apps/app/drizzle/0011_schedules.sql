CREATE TABLE "schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"account_id" uuid NOT NULL,
	"to_account_id" uuid,
	"category_id" uuid,
	"amount" numeric(14, 2) NOT NULL,
	"description" text NOT NULL,
	"note" text,
	"every" integer DEFAULT 1 NOT NULL,
	"unit" text NOT NULL,
	"anchor_on" date NOT NULL,
	"done" integer DEFAULT 0 NOT NULL,
	"next_on" date,
	"end_on" date,
	"remaining" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_schedules_amount" CHECK ("schedules"."amount" > 0),
	CONSTRAINT "ck_schedules_every" CHECK ("schedules"."every" between 1 and 366),
	CONSTRAINT "ck_schedules_remaining" CHECK ("schedules"."remaining" is null or "schedules"."remaining" >= 0),
	CONSTRAINT "ck_schedules_shape" CHECK (("schedules"."kind" = 'transfer') = ("schedules"."to_account_id" is not null) and "schedules"."to_account_id" is distinct from "schedules"."account_id" and ("schedules"."kind" <> 'transfer' or "schedules"."category_id" is null))
);
--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_to_account_id_accounts_id_fk" FOREIGN KEY ("to_account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_schedules_user_next" ON "schedules" USING btree ("user_id","next_on");--> statement-breakpoint
CREATE INDEX "ix_schedules_account" ON "schedules" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "ix_schedules_to_account" ON "schedules" USING btree ("to_account_id");--> statement-breakpoint
CREATE INDEX "ix_schedules_category" ON "schedules" USING btree ("category_id");