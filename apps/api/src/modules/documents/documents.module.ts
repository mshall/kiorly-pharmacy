import { Module } from "@nestjs/common";
import { DocumentVerifyController, DocumentsController } from "./documents.controller";
import { DocumentsService } from "./documents.service";

@Module({ controllers: [DocumentsController, DocumentVerifyController], providers: [DocumentsService], exports: [DocumentsService] })
export class DocumentsModule {}
