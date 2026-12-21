import {RaitonCommand} from "raiton/core"
import type {Command} from "commander"
import {AnalyticsCliService, type CliResult} from "../cli/service.ts"

function emit(result: CliResult, options: Record<string, any> = {}): void {
  if (result.data !== undefined) {
    if (options.json || options.ci) {
      process.stdout.write(JSON.stringify({
        code: result.code,
        ...((result.data && typeof result.data === "object") ? result.data as object : {result: result.data}),
      }) + "\n")
    } else if (result.message) {
      process.stdout.write(`${result.message}\n`)
    } else if (typeof result.data === "string") {
      process.stdout.write(`${result.data}\n`)
    } else {
      process.stdout.write(JSON.stringify(result.data, null, 2) + "\n")
    }
  } else if (result.message) {
    if (options.json || options.ci) process.stdout.write(JSON.stringify({code: result.code, message: result.message}) + "\n")
    else process.stdout.write(`${result.message}\n`)
  }
  process.exitCode = result.code
}

export abstract class AnalyticsDomainCommand extends RaitonCommand {
  protected readonly service: AnalyticsCliService

  constructor(cli: Command, workdir: string, appdir = "") {
    super(cli, workdir, appdir)
    this.service = new AnalyticsCliService(workdir)
  }

  protected get analyticsParent(): Command {
    const existing = this.cli.commands.find(command => command.name() === "analytics")
    if (existing) return existing
    return this.cli
      .command("analytics")
      .description("Analytics produit : ingestion, identités, funnels, rétention, cohortes, CDP et privacy (@raiton/analytics)")
  }

  protected options(command: any): Record<string, any> {
    if (command && typeof command.opts === "function") return command.opts()
    return command && typeof command === "object" ? command : {}
  }

  protected async done(result: CliResult | Promise<CliResult>, options: Record<string, any> = {}): Promise<void> {
    emit(await result, options)
  }
}

export class InitCommand extends AnalyticsDomainCommand {
  readonly name = "init"
  readonly description = "Configure @raiton/analytics dans une application Raiton"
  readonly version = "0.1.0-beta.1"

  register(): void {
    this.cli.command("init")
      .description(this.description)
      .option("--yes", "Mode non interactif")
      .option("--capabilities <liste>", "Capacités séparées par des virgules (foundation, ingestion, identity, funnels, retention, cohorts, cdp, privacy)")
      .option("--orm <orm>", "prisma, drizzle, typeorm, kysely, sequelize, generic")
      .option("--dialect <dialect>", "postgres, mysql, sqlite")
      .option("--directory <directory>", "Répertoire de persistance")
      .option("--multi-tenant", "Active le mode multi-tenant")
      .option("--with-persistence", "Génère les artefacts de persistance")
      .option("--dry-run", "Aucune écriture")
      .option("--force", "Remplace la configuration existante")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.init(this.options(command)), this.options(command)))
  }
}

export class TrackCommand extends AnalyticsDomainCommand {
  readonly name = "track"
  readonly description = "Envoie un événement analytics de test"
  readonly version = "0.1.0-beta.1"

  register(): void {
    this.cli.command("track")
      .description(this.description)
      .option("--name <evenement>", "Nom de l'événement")
      .option("--event <evenement>", "Alias de --name")
      .option("--event-id <id>", "Identifiant d'idempotence")
      .option("--properties <json|fichier>", "Propriétés de l'événement")
      .option("--occurred-at <iso>", "Horodatage ISO")
      .option("--identity-id <id>", "Identité analytique")
      .option("--anonymous-id <id>", "Identifiant anonyme")
      .option("--user-id <id>", "Identifiant utilisateur")
      .option("--source <source>", "server ou client")
      .option("--actor-id <acteur>", "Acteur")
      .option("--tenant-id <tenant>", "Tenant")
      .option("--organization-id <organisation>", "Organisation")
      .option("--correlation-id <id>", "Corrélation")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.track(this.options(command)), this.options(command)))
  }
}

export class ReportCommand extends AnalyticsDomainCommand {
  readonly name = "report"
  readonly description = "Produit un funnel, une rétention ou une cohorte"
  readonly version = "0.1.0-beta.1"

  register(): void {
    this.cli.command("report")
      .description(this.description)
      .option("--kind <type>", "funnel, retention ou cohort")
      .option("--funnel <id|nom>", "Funnel à calculer")
      .option("--steps <liste>", "Étapes du funnel créé si absent")
      .option("--cohort <id|nom>", "Cohorte à calculer")
      .option("--events <liste>", "Événements de la cohorte créée si absente")
      .option("--name <nom>", "Nom du funnel ou de la cohorte")
      .option("--period <periode>", "day ou week")
      .option("--periods <nombre>", "Nombre de périodes")
      .option("--start <iso>", "Début ISO")
      .option("--end <iso>", "Fin ISO")
      .option("--segment-id <id>", "Segment")
      .option("--window-seconds <secondes>", "Fenêtre du funnel")
      .option("--quota <nombre>", "Quota de cohorte")
      .option("--sample-rate <taux>", "Taux d'échantillonnage")
      .option("--actor-id <acteur>", "Acteur")
      .option("--tenant-id <tenant>", "Tenant")
      .option("--organization-id <organisation>", "Organisation")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.report(this.options(command)), this.options(command)))
  }
}

export class DoctorCommand extends AnalyticsDomainCommand {
  readonly name = "doctor"
  readonly description = "Diagnostique les schémas, consentements et destinations"
  readonly version = "0.1.0-beta.1"

  register(): void {
    this.cli.command("doctor")
      .description(this.description)
      .option("--orm <orm>", "ORM attendu dans le manifeste")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.doctor(this.options(command)), this.options(command)))
  }
}

export class CapabilitiesCommand extends AnalyticsDomainCommand {
  readonly name = "capabilities"
  readonly description = "Liste les capacités @raiton/analytics et leur état"
  readonly version = "0.1.0-beta.1"

  register(): void {
    this.cli.command("capabilities")
      .description(this.description)
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.capabilities(this.options(command)), this.options(command)))
  }
}

export class GenerateCommand extends AnalyticsDomainCommand {
  readonly name = "generate"
  readonly description = "Génère les artefacts de persistance ORM-agnostiques"
  readonly version = "0.1.0-beta.1"

  register(): void {
    this.cli.command("generate")
      .description(this.description)
      .option("--orm <orm>", "prisma, drizzle, typeorm, kysely, sequelize, generic")
      .option("--dialect <dialect>", "postgres, mysql, sqlite")
      .option("--entity <nom>", "Entité(s) à générer")
      .option("--artifact <nom>", "Artefact(s) à générer")
      .option("--patch", "Met à jour les fichiers générés en préservant la zone d'extension")
      .option("--dry-run", "Aucune écriture")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.generate(this.options(command)), this.options(command)))
  }
}

export class PrivacyCommand extends AnalyticsDomainCommand {
  readonly name = "privacy"
  readonly description = "Supprime ou anonymise les données d'un sujet (confirmation requise)"
  readonly version = "0.1.0-beta.1"

  register(): void {
    this.cli.command("privacy")
      .description(this.description)
      .option("--action <action>", "delete ou anonymize")
      .option("--subject <identifiant>", "Sujet à traiter")
      .option("--confirm", "Confirme l'opération destructrice")
      .option("--yes", "Alias de --confirm")
      .option("--dry-run", "Aucune écriture")
      .option("--actor-id <acteur>", "Acteur")
      .option("--tenant-id <tenant>", "Tenant")
      .option("--organization-id <organisation>", "Organisation")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.privacy(this.options(command)), this.options(command)))
  }
}

const DOMAIN_COMMANDS = [
  InitCommand, TrackCommand, ReportCommand, DoctorCommand, CapabilitiesCommand, GenerateCommand, PrivacyCommand,
]

export default class AnalyticsCommand extends AnalyticsDomainCommand {
  readonly name = "analytics"
  readonly description = "Analytics produit (@raiton/analytics)"
  readonly version = "0.1.0-beta.1"

  register(): void {
    const analytics = this.analyticsParent
    for (const CommandClass of DOMAIN_COMMANDS) {
      const command = new CommandClass(analytics, this.workdir, this.appdir)
      command.register()
    }
  }
}

export {AnalyticsCommand}
