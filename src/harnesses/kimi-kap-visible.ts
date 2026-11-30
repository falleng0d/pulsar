const TICKET = /[a-zA-Z0-9]{6}\.[a-f0-9]{32}/;
const START =
	"If this task needs a Pulsar message, use Bash with the exact command pulsar agent-send ";
const END =
	" 'recipient-agent-id' 'message'. Use the recipient’s full Pulsar agent ID. This ticket permits one send during this prompt for five minutes. The command stages the message. Pulsar verifies the completed tool call before sending it.";

export function kimiKapSendHint(ticket: string): string {
	return `${START}${ticket}${END}`;
}

/** The display copy of a user input. Keep the provider turn intact for verification. */
export function kimiKapVisibleText(text: string): string {
	const index = text.lastIndexOf(START);
	if (
		index < 0 ||
		(index > 0 && text[index - 1] !== "\n") ||
		!text.endsWith(END)
	)
		return text;
	const ticket = text.slice(index + START.length, -END.length);
	if (ticket.length !== 39 || !TICKET.test(ticket)) return text;
	return text.slice(0, index).replace(/\n+$/, "");
}

/** Only the generated ticket in a native agent-send command is private. */
export function kimiKapVisibleCommand(command: string): string {
	return command.replace(
		new RegExp(`^pulsar agent-send ${TICKET.source}(?= )`),
		"pulsar agent-send [ticket]",
	);
}
