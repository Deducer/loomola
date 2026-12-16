CREATE TABLE "meeting_agendas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"event_key" text,
	"title" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"project" text NOT NULL,
	"prepared_by" text NOT NULL,
	"body" text NOT NULL,
	"owner_edited" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"media_object_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "meeting_agendas" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "meeting_agendas" ADD CONSTRAINT "meeting_agendas_media_object_id_media_objects_id_fk" FOREIGN KEY ("media_object_id") REFERENCES "public"."media_objects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agenda_occurrence" ON "meeting_agendas" USING btree ("owner_id","title","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agenda_provider_event" ON "meeting_agendas" USING btree ("owner_id","event_key");--> statement-breakpoint
CREATE UNIQUE INDEX "agenda_recording" ON "meeting_agendas" USING btree ("media_object_id");--> statement-breakpoint
CREATE INDEX "agenda_upcoming" ON "meeting_agendas" USING btree ("owner_id","starts_at");