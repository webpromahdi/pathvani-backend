import path from "node:path";
import ejs from "ejs";
import nodemailer, { type Transporter } from "nodemailer";
import { getEnvConfig } from "../config/index.js";

export interface SendTemplatedEmailInput {
	to: string;
	subject: string;
	template:
		| "registration-otp"
		| "welcome-learner"
		| "forgot-password"
		| "password-changed"
		| "account-invite";
	data: Record<string, unknown>;
}

let transporterInstance: Transporter | null = null;

function getTransporter(): Transporter {
	if (!transporterInstance) {
		const config = getEnvConfig();
		transporterInstance = nodemailer.createTransport({
			service: "gmail",
			auth: {
				user: config.SMTP_USERNAME,
				pass: config.SMTP_PASSWORD,
			},
		});
	}

	return transporterInstance;
}

export async function verifyEmailConnection(): Promise<void> {
	await getTransporter().verify();
}

export async function sendTemplatedEmail({
	to,
	subject,
	template,
	data,
}: SendTemplatedEmailInput): Promise<void> {
	const config = getEnvConfig();
	const templatePath = path.join(
		process.cwd(),
		"src",
		"templates",
		`${template}.ejs`,
	);

	const html = await ejs.renderFile(templatePath, data);

	await getTransporter().sendMail({
		from: config.EMAIL_SENDER,
		to,
		subject,
		html,
	});
}
