const fs = require("node:fs")
const path = require("node:path")

const {
	ComponentType,
	MessageFlags
} = require("discord-api-types/v10")

const { hash } = require("imghash")
const { default: leven } = require("leven")

const passthrough = require("./passthrough")

const { sync, snow, cloud, db, caches,timingOutSetIgnoreSpam, userRecentMessages, imageHashes, userImageHashesIndex, config, userTimeoutSpamIndex } = passthrough

/** @type {typeof import("./utils")} */
const utils = sync.require("./utils")
/** @type {typeof import("./bannedHashes")} */
const bannedHashes = sync.require("./bannedHashes.js")

const starboardContentFormat = "%emoji %reactions %jump"

// [Mod, Admin, Helper]
const physModGoodRoles = ["947414444550549515", "673969281444216834", "1062898572686798960"]
module.exports.physModGoodRoles = physModGoodRoles
// [Staff]
const mumsHouseGoodRoles = ["297202820162125824"]
module.exports.mumsHouseGoodRoles = mumsHouseGoodRoles
const physModGuildID = "231062298008092673"
module.exports.physModGuildID = physModGuildID
const mumsHouseGuildID = "214249708711837696"
module.exports.mumsHouseGuildId = mumsHouseGuildID
/** @type {Record<string, string>} */
const reportChannelMap = {
	// Physics Mod: admin-messages
	[physModGuildID]: "934909491613421598",
	// Mum's House: 4k_cctv
	[mumsHouseGuildID]: "300752762973585418"
}
module.exports.reportChannelMap = reportChannelMap
const imageMimes = new Set(["image/png", "image/gif", "image/jpg", "image/jpeg", "image/webp"])
const videoMimes = new Set(["video/mp4", "video/mov", "video/webm"])

const physModGeneralID = "882927654007881778"
module.exports.physModGeneralID = physModGeneralID

const downloadProMessage = "Here's a video on how to download physics mod pro! The downloads are only through [Patreon](<https://patreon.com/Haubna>) and [Ko-Fi](<https://ko-fi.com/haubna>), but you don't *have* to pay.\nSupport is always appreciated however!"

/** @type {Parameters<typeof utils.checkTriggers>["1"]} */
const triggerMap = {
	"scams": {
		ignoreRoles: [...physModGoodRoles, ...mumsHouseGoodRoles],
		matchers: [
			/20/,
			/50/,
			/steam/i,
			/gift/i,
			/(?:https?:\/\/)?discord\.gg\/\w+/,
			/https?:\/\/t\.me\//,
			/\[steam/i,
			/(?:(?:i will)|(?:i[^l]?ll)) (?:(?:teach)|(?:help)(?: the first))? \d+/i
		],
		test(positions) {
			return utils.buildCase(positions, 10, 0, 2) // 20 steam
				|| utils.buildCase(positions, 10, 0, 3) // 20 gift
				|| utils.buildCase(positions, 10, 1, 2) // 50 steam
				|| utils.buildCase(positions, 10, 1, 3) // 50 gift
				|| utils.buildCase(positions, 10, 3, 1) // gift 50
				|| utils.buildCase(positions, -1, 4) // discord link (possibly nsfw)
				|| utils.buildCase(positions, -1, 5) // telegram short link
				|| utils.buildCase(positions, 15, 3, 6) // gift ... [steam (using a masked link)
				|| utils.buildCase(positions, 10, 7) // I'll help the first 20...
		},
		async trigger(msg, force) {
			if (!msg.guild_id) return

			const timeoutAndReport = !timingOutSetIgnoreSpam.has(msg.author.id) || !!force
			markSpamming(msg.author.id)

			/** @type {Array<Promise<any>>} */
			const promises = [snow.channel.deleteMessage(msg.channel_id, msg.id, "scamming")]

			if (timeoutAndReport) {
				const timeout = new Date()
				timeout.setDate(timeout.getDate() + 7) // 1 week timeout
				promises.push(
					snow.guild.editGuildMember(msg.guild_id, msg.author.id, {
						communication_disabled_until: timeout.toISOString()
					})
				)
			}

			const cont = await Promise.all(promises).then(() => true).catch(() => false)
			if (!cont) return console.log(`Failed to timeout user ${msg.author.username} (${msg.author.id}) for possible scam\n\n${msg.content}`)

			if (!timeoutAndReport) return

			const channel = reportChannelMap[msg.guild_id]
			if (!channel) return

			const offendingContent = `${msg.content.slice(0, 1900)}${msg.content.length > 1900 ? "..." : ""}`
			/** @type {Array<string>} */
			// @ts-expect-error
			const offendingImageHashes = [...new Set((userImageHashesIndex.get(msg.author.id) ?? []).map(aid => imageHashes.get(aid)).filter(h => !!h))]

			console.log("offending hashes timed out for:", offendingImageHashes)

			/** @type {{ files: Array<{ href: string }> }} */
			const inPublicDeleted = await fetch(`${config.copyparty_base_url}/public/automod_delete?ls&pw=${encodeURIComponent(config.copyparty_password)}`).then(d => d.json()).catch(() => ({ files: [] }))

			await snow.channel.createMessage(channel, {
				content: `Timed out <@${msg.author.id}> for scamming.${offendingContent.length ? `\`\`\`\n${offendingContent}\`\`\`` : ""}`
			})

			const images = offendingImageHashes.map(h => {
				const found = inPublicDeleted.files.find(f => f.href.startsWith(h))
				return found ? `<${config.copyparty_base_url}/public/automod_delete/${found.href}>` : ""
			}).filter(s => s.length)

			if (!images.length) return
			snow.channel.createMessage(channel, {
				content: `Images posted:\n${images.join("\n")}`
			}).catch(() => void 0)
		}
	},
	"phys_download": {
		guild: physModGuildID,
		matchers: [/how /i, / get /i, / download /i, / ?physics/i, / pro/i, /buy/i, /patreon /i, / tier/i],
		test(positions) {
			return utils.buildCase(positions, 15, 0, 1, 3) // how get physics
				|| utils.buildCase(positions, 15, 0, 1, 4) // how get pro
				|| utils.buildCase(positions, 15, 0, 2, 3) // how download physics
				|| utils.buildCase(positions, 15, 0, 2, 4) // how download pro
				|| utils.buildCase(positions, 15, 1, 4) // get pro
				|| utils.buildCase(positions, 15, 2, 4) // download pro
				|| utils.buildCase(positions, 15, 5, 4) // buy pro
				|| utils.buildCase(positions, 10, 6, 7) // patreon tier
				|| utils.buildCase(positions, 10, 0, 5) // how buy
		},
		trigger(msg) {
			const file = {
				name: "pysiksmodtutorial.mp4",
				file: fs.createReadStream(path.join(__dirname, "./assets/download-pro.mp4"))
			}
			if (msg.channel_id === physModGeneralID) {
				snow.channel.createMessage(msg.channel_id, {
					content: downloadProMessage,
					files: [file],
					message_reference: {
						message_id: msg.id,
						channel_id: msg.channel_id,
						guild_id: msg.guild_id
					}
				}).catch(() => void 0)
			}	else {
				snow.channel.deleteMessage(msg.channel_id, msg.id).catch(() => void 0)
				snow.channel.createMessage(physModGeneralID, {
					content: `<@${msg.author.id}> this is the channel you should ask for support about physics mod in. To answer your question:\n${downloadProMessage}`,
					files: [file]
				}).catch(() => void 0)
			}
		}
	},
	"phys_pojav": {
		guild: physModGuildID,
		matchers: [/work/i, / with /i, / ?pojav/i],
		test(positions) {
			return utils.buildCase(positions, 15, 0, 1, 2) // work with pojav
				|| utils.buildCase(positions, 15, 2, 0) // pojav work
		},
		trigger(msg) {
			snow.channel.createMessage(msg.channel_id, {
				content: "Physics Mod does not work with Pojav. No efforts are currently being made to make Physics Mod work with Pojav or any other launcher made for ARM based CPUs. If your platform supports x86 instruction emulation/translation, use that.",
				message_reference: {
					message_id: msg.id,
					channel_id: msg.channel_id,
					guild_id: msg.guild_id
				}
			}).catch(() => void 0)
		}
	},
	"phys_bump": {
		guild: physModGuildID,
		matchers: [/^(?:[^ ]+)?bump(?:[^ ]+)?$/i],
		test(positions) {
			return positions[0] !== -1
		},
		trigger(msg) {
			snow.channel.deleteMessage(msg.channel_id, msg.id).catch(() => void 0)
		}
	}
}
module.exports.triggerMap = triggerMap

/** @param {{ member?: { roles: Array<string> } }} msg */
const isScamExempt = msg => !!triggerMap.scams.ignoreRoles?.some(r => msg.member?.roles.includes(r))

/** @type {Map<string, NodeJS.Timeout>} */
const ignoreSpamTimers = new Map()
/** @param {string} userID */
function markSpamming(userID) {
	timingOutSetIgnoreSpam.add(userID)
	clearTimeout(ignoreSpamTimers.get(userID))
	ignoreSpamTimers.set(userID, setTimeout(() => {
		timingOutSetIgnoreSpam.delete(userID)
		ignoreSpamTimers.delete(userID)
	}, 10000))
}

/** @param {import("discord-api-types/v10").APIAttachment} a */
const isHashableImage = a => !!a.content_type && imageMimes.has(a.content_type) && a.size <= 1024 * 1024 * 50 // only download up to 50MB images

/** @param {Array<import("discord-api-types/v10").APIEmbed>} embeds */
const embedProxyURLs = embeds => embeds.flatMap(e => [e.image?.proxy_url, e.thumbnail?.proxy_url]).filter(/** @returns {u is string} */ u => u !== undefined)
// re-encodes, resizes and slight crops shift a few chars of a perceptual hash
/** @param {string | undefined} h */
const isBannedHash = h => !!h && bannedHashes.hashes.some(b => leven(b, h) <= 4)

/**
 * How long it should take to re-type that same message. At 5 characters, someone at a reasonably fast typing speed
 * could re-send it within 1 second. Sending multiple times within 1 second is copy paste spamming or scamming.
 * 50 characters would be 10 seconds
 * @param {string} content
 * @param {number} attachmentCount
 */
const retypeDuration = (content, attachmentCount) => content.length && !attachmentCount ? 0.2 * content.length * 1000 : 3000 * attachmentCount

/**
 * @param {Pick<import("discord-api-types/v10").APIMessage, "content" | "attachments">} a
 * @param {Pick<import("discord-api-types/v10").APIMessage, "content" | "attachments">} b
 */
function isSameMessage(a, b) {
	return a.content === b.content &&
		a.attachments.length === b.attachments.length &&
		a.attachments.every(a1 => b.attachments.some(a2 => { // order doesnt matter
			const h1 = imageHashes.get(a1.id), h2 = imageHashes.get(a2.id)
			// videos, other files and failed hashes have no hash. Compare those by size instead
			return h1 && h2 ? leven(h1, h2) <= 4 : a1.size === a2.size
		}))
}

/**
 * @param {import("discord-api-types/v10").APIUser} author
 * @param {string} content
 * @param {Array<unknown>} attachments only the length is used
 */
function makeUserIndexDeleteTimeout(author, content, attachments) {
	if (userTimeoutSpamIndex.has(author.id)) clearTimeout(userTimeoutSpamIndex.get(author.id))
	const timeout = setTimeout(() => {
		userRecentMessages.delete(author.id)
		for (const aid of userImageHashesIndex.get(author.id) ?? []) {
			imageHashes.delete(aid)
		}
		userImageHashesIndex.delete(author.id)
		userTimeoutSpamIndex.delete(author.id)
	}, retypeDuration(content, attachments.length))
	userTimeoutSpamIndex.set(author.id, timeout)
}

/** @param {Array<{ name: string, ext: string | undefined, data: Buffer }>} files name should be the image hash if there is one */
async function uploadOffendingImages(files) {
	/** @type {{ files: Array<{ href: string }> }} */
	const inPublicDeleted = await fetch(`${config.copyparty_base_url}/public/automod_delete?ls&pw=${encodeURIComponent(config.copyparty_password)}`).then(d => d.json()).catch(() => ({ files: [] }))
	// prevent multi uploads
	const notAlreadyUploaded = files.filter(f => !inPublicDeleted.files.some(i => i.href.startsWith(f.name)))
	if (!notAlreadyUploaded.length) return
	await Promise.all(
		notAlreadyUploaded.map(f =>
			fetch(`${config.copyparty_base_url}/public/automod_delete/${f.name}.${f.ext}?pw=${encodeURIComponent(config.copyparty_password)}&life=86400`, { // file lifetime of 1 day
				method: "put",
				// @ts-expect-error IT WORKS AS A BUFFER
				body: new Blob([f.data])
			})
		)
	).catch(console.error)
	console.log("uploaded files of likely scamming")
}

sync.addTemporaryListener(snow.requestHandler, "requestError", (_reqID, info) => console.error(info, info.request.data))
sync.addTemporaryListener(snow.requestHandler, "rateLimit", console.error)
sync.addTemporaryListener(
	cloud,
	"dispatch",
	/** @param {import("cloudstorm").IGatewayDispatch} data */
	async data => {
		switch (data.t) {

			case "INTERACTION_CREATE": {
				// @ts-ignore
				if (data.d.type === 2) passthrough.commands.handle(data.d, passthrough.snow)
				break
			}

			case "MESSAGE_CREATE": {
				if (data.d.author.bot) return

				utils.setCachedObject("message", data.d.id, data.d, 1000 * 60 * 60) // cache messages for 1h for starboard

				if (timingOutSetIgnoreSpam.has(data.d.author.id)) return snow.channel.deleteMessage(data.d.channel_id, data.d.id, "Likely spam scamming").catch(() => void 0)
				if (utils.checkTriggers(data.d, triggerMap)) return
				if (await utils.checkCrashLog(data.d)) return
				if (isScamExempt(data.d)) break

				const previousMessageIDs = userRecentMessages.get(data.d.author.id) ?? [] // spamming across channels scam detection
				userRecentMessages.set(data.d.author.id, previousMessageIDs)

				/** @type {Array<{ info: import("discord-api-types/v10").APIAttachment, data: Buffer, hash: string }>} */
				let downloaded = []

				if (data.d.attachments.length) {
					const before = Date.now()
					const notRecognized = data.d.attachments.filter(a => a.content_type && !imageMimes.has(a.content_type) && !videoMimes.has(a.content_type))
					if (notRecognized.length) console.log(`Message contains file types not recognized: ${notRecognized.map(a => a.content_type).join(", ")}`)
					const images = data.d.attachments.filter(a => isHashableImage(a))
					const existingHashes = userImageHashesIndex.get(data.d.author.id) ?? []
					userImageHashesIndex.set(data.d.author.id, existingHashes)

					if (userTimeoutSpamIndex.has(data.d.author.id)) makeUserIndexDeleteTimeout(data.d.author, data.d.content, data.d.attachments)

					// allSettled so one broken image can't hide the rest
					const results = await Promise.allSettled(
						images.map(i => fetch(i.url)
							.then(r => r.arrayBuffer())
							.then(async b => {
								const data = Buffer.from(b)
								return { info: i, data, hash: await hash(data) }
							}))
					)
					downloaded = results.flatMap(r => r.status === "fulfilled" ? [r.value] : [])
					if (downloaded.length < images.length) console.error(`${images.length - downloaded.length} image(s) failed to download or hash. Not retrying`)
					for (const d of downloaded) {
						existingHashes.push(d.info.id)
						imageHashes.set(d.info.id, d.hash)
					}
					if (downloaded.length) console.log(`${images.length} image(s) took ${Date.now() - before}ms to hash\n${downloaded.map(d => d.hash).join("\n")}`)
				}

				const previousMessagesIncludesThisMessage = previousMessageIDs
					.map(id => {
						/** @type {import("discord-api-types/v10").APIMessage | null} */
						const m = utils.getCachedObject("message", id)
						return m
					})
					.filter(m => !!m)
					.filter(m => isSameMessage(m, data.d))

				if (!previousMessageIDs.length) makeUserIndexDeleteTimeout(data.d.author, data.d.content, data.d.attachments)

				previousMessageIDs.push(data.d.id)

				if (previousMessagesIncludesThisMessage.length || downloaded.some(d => isBannedHash(d.hash))) {
					markSpamming(data.d.author.id)
					if (downloaded.length) await uploadOffendingImages(downloaded.map(d => ({ name: d.hash, ext: d.info.content_type?.replace("image/", ""), data: d.data })))
					triggerMap["scams"].trigger(data.d, true)
					for (const msg of previousMessagesIncludesThisMessage) {
						snow.channel.deleteMessage(msg.channel_id, msg.id, "Likely spam scamming").catch(() => void 0)
					}
					return
				}

				if (timingOutSetIgnoreSpam.has(data.d.author.id)) return snow.channel.deleteMessage(data.d.channel_id, data.d.id, "Likely spam scamming").catch(() => void 0)

				break
			}

			case "MESSAGE_UPDATE": {
				starboardMessageHandler("update", data.d).catch(() => void 0)
				/** @type {import("discord-api-types/v10").APIMessage | null} */
				const previousMessageData = utils.getCachedObject("message", data.d.id)
				if (!previousMessageData) return // only non bot messages from the last hour are cached
				const scannedEmbedURLs = new Set(embedProxyURLs(previousMessageData.embeds))
				// attachment urls are signed and can change between events, so go by id
				const scannedAttachmentIDs = new Set(previousMessageData.attachments.map(a => a.id))
				previousMessageData.content = data.d.content
				previousMessageData.embeds = data.d.embeds
				previousMessageData.attachments = data.d.attachments
				previousMessageData.edited_timestamp = data.d.edited_timestamp

				// scammers send something harmless and then edit the scam in
				if (utils.checkTriggers(data.d, { scams: triggerMap.scams })) return
				if (isScamExempt(data.d)) break

				// Attachments are on Discord's cdn and embeds go through Discord's proxy. Never follow the original link as that hands the bot's IP to the scammer
				const imageURLs = [
					...data.d.attachments.filter(a => !scannedAttachmentIDs.has(a.id) && isHashableImage(a)).map(a => a.url),
					...new Set(embedProxyURLs(data.d.embeds).filter(u => !scannedEmbedURLs.has(u)))
				]

				const results = await Promise.allSettled(
					imageURLs.map(u => fetch(u)
						.then(async r => ({ url: u, ext: r.headers.get("content-type")?.replace("image/", ""), data: Buffer.from(await r.arrayBuffer()) }))
						.then(async d => ({ ...d, hash: await hash(d.data) })))
				)
				const downloaded = results.flatMap(r => r.status === "fulfilled" ? [r.value] : [])
				if (downloaded.length < imageURLs.length) console.error(`${imageURLs.length - downloaded.length} edited in image(s) failed to download or hash. Not retrying`)

				// Messages by the same user that became the same as this one within the retype window. Catches editing many messages into the same scam.
				// edited_timestamp is null when Discord only resolved embeds, which isn't the user doing anything
				/** @type {Array<import("discord-api-types/v10").APIMessage>} */
				const sameMessages = []
				if (data.d.edited_timestamp) {
					const editedAt = Date.parse(data.d.edited_timestamp)
					const window = retypeDuration(data.d.content, data.d.attachments.length)
					/** @type {Map<string, import("discord-api-types/v10").APIMessage>} */
					const cachedMessages = caches["message"] ?? new Map()
					for (const m of cachedMessages.values()) {
						if (m.id !== data.d.id && m.author.id === data.d.author.id && Math.abs(editedAt - Date.parse(m.edited_timestamp ?? m.timestamp)) < window && isSameMessage(m, data.d)) sameMessages.push(m)
					}
				}

				if (!sameMessages.length && !downloaded.some(d => isBannedHash(d.hash))) break
				markSpamming(data.d.author.id)

				const existingHashes = userImageHashesIndex.get(data.d.author.id) ?? []
				userImageHashesIndex.set(data.d.author.id, existingHashes)
				for (const d of downloaded) {
					existingHashes.push(d.url)
					imageHashes.set(d.url, d.hash)
				}
				makeUserIndexDeleteTimeout(data.d.author, data.d.content, downloaded)

				if (downloaded.length) await uploadOffendingImages(downloaded.map(d => ({ name: d.hash, ext: d.ext, data: d.data })))
				triggerMap["scams"].trigger(data.d, true)
				for (const m of sameMessages) {
					snow.channel.deleteMessage(m.channel_id, m.id, "Likely spam scamming").catch(() => void 0)
				}
				break
			}

			case "MESSAGE_DELETE": {
				utils.deleteCachedObject("message", data.d.id)
				// todo delete messages from userRecentMessages
				db.all("DELETE FROM starboard_map WHERE message_id =?", [data.d.id]).catch(() => void 0)
				break
			}

			case "MESSAGE_REACTION_ADD": {
				starboardMessageHandler("add", data.d).catch(() => void 0)
				break
			}

			case "MESSAGE_REACTION_REMOVE": {
				starboardMessageHandler("remove", data.d).catch(() => void 0)
				break
			}

			default: break
		}
	}
)
sync.addTemporaryListener(cloud, "error", console.error)

/** @type {Set<string>} */
const deferedChanges = new Set()

/**
 * For some reason keyof <RecordHere> doesn't work so this is necessary
 * @template T
 * @typedef {T extends Record<infer R, any> ? R : never} RKeys
 */

/**
 * @typedef {{
 * 	"update": import("discord-api-types/v10").GatewayMessageUpdateDispatchData,
 * 	"add": import("discord-api-types/v10").GatewayMessageReactionAddDispatchData,
 * 	"remove": import("discord-api-types/v10").GatewayMessageReactionRemoveDispatchData
 * }} StarboardHandlerDataMap
 */

/**
 * @template {RKeys<StarboardHandlerDataMap>} D
 * @param {D} mode
 * @param {StarboardHandlerDataMap[RKeys<StarboardHandlerDataMap>]} data
 */
async function starboardMessageHandler(mode, data) {
	/** @type {StarboardHandlerDataMap["update"]} */ // @ts-ignore
	const update = data,
	/** @type {StarboardHandlerDataMap["add"]} */ // @ts-ignore
	add = data,
	/** @type {StarboardHandlerDataMap["remove"]} */ // @ts-ignore
	remove = data // yes this is necessary. Type narrowing wouldn't work

	let guildID, channelID, messageID, userID

	switch (mode) {
		case "add":
			guildID = add.guild_id; channelID = add.channel_id; messageID = add.message_id; userID = add.user_id
			break
		case "remove":
			guildID = remove.guild_id; channelID = remove.channel_id; messageID = remove.message_id; userID = remove.user_id
			break
		case "update":
			// @ts-expect-error
			guildID = update.guild_id; channelID = update.channel_id; messageID = update.id; userID = update.member?.user?.id ?? update.author?.id
			break
		default: throw new Error("No")
	}

	if (!guildID) return

	/** @type {DBStarboards | undefined} */
	const sb = await db.get("SELECT * FROM starboards WHERE guild_id =?", guildID)
	if (!sb) return

	if (sb.ignore_channel_ids?.split(",").includes(channelID)) return

	/** @type {import("discord-api-types/v10").APIMessage | null} */
	const cached = utils.getCachedObject("message", messageID)

	if (mode === "update" && cached) Object.assign(cached, update)

	const message = cached ?? await utils.fetchObjectWithCache(snow.channel.getChannelMessage.bind(snow.channel), "message", messageID, 1000 * 60 * 60 * 6, channelID, messageID).catch(() => void 0)
	if (!message) return
	if (!message.reactions) message.reactions = []


	if (mode === "add" || mode === "remove") {
		if (sb.emoji !== (add ?? remove).emoji.name) return
	}

	if (mode === "add" && message.author.id === userID) snow.channel.createMessage(channelID, { content: `🚨🚨 <@${userID}> IS A THOT AND SELF-STARRED THEIR MEME 🚨🚨` }).catch(() => void 0)
	if (mode === "add" || mode === "remove") {
		const existingReaction = message.reactions.find(r => r.emoji.name === (add ?? remove).emoji.name) // add ?? remove for type safety
		if (!existingReaction && mode === "add") message.reactions.push({ count: 1, count_details: { burst: 0, normal: 0 }, me: false, me_burst: false, emoji: add.emoji, burst_colors: [] })

		if (existingReaction && !!cached) { // the message was fetched after the fact. Don't modify
			if (mode === "add") existingReaction.count++
			else existingReaction.count--
		}
	}

	if (deferedChanges.has(messageID)) return

	const reaction = message.reactions.find(r => r.emoji.name === sb.emoji)
	if (!reaction) return

	const embeddedContentToUse = message.attachments.filter(i => i.content_type?.startsWith("image/") || i.content_type?.startsWith("video/")).map(i => i.url)
	embeddedContentToUse.push(...message.embeds.filter(e => e.thumbnail?.url || e.video?.url).map(e => e.video ? e.video.url : e.thumbnail?.url).filter(t => t !== undefined))

	/** @type {import("discord-api-types/v10").APIContainerComponent} */
	const container = message.content.length
		? { type: ComponentType.Container, components: [{ type: ComponentType.TextDisplay, content: message.content.slice(0, 1899) }] }
		: { type: ComponentType.Container, components: [] }

	if (embeddedContentToUse.length) {
		container.components.push({
			type: ComponentType.MediaGallery,
			items: embeddedContentToUse.slice(0, 9).map(i => ({ media: { url: i } }))
		})
	}

	container.components.unshift({
		type: ComponentType.TextDisplay,
		content: `<@${message.author.id}>`
	})

	/** @type {Array<import("discord-api-types/v10").APIMessageTopLevelComponent>} */
	const components = [container]

	/* if (key && embeddedContentToUse) {
		if (key === "video") embed.image = { url: "https://b.catgirlsare.sexy/4W4iqLSlAOWw.png" } // Discord doesn't allow video embeds
		else embed[key] = { url: embeddedContentToUse }
	}*/

	deferedChanges.add(messageID) // added before any await so 2 reactions at once can't both create a post
	/** @type {DBStarboardMap | undefined} */
	let existingPost
	try {
		existingPost = await db.get("SELECT * FROM starboard_map WHERE message_id =?", [messageID])
		if (!existingPost) {
			const instantPromote = mode === "add" && !!sb.instant_promote_role_ids?.split(",").find(r => add.member?.roles.includes(r))
			if (reaction.count >= sb.min || instantPromote) {
				components.unshift({ type: ComponentType.TextDisplay, content: utils.replace(starboardContentFormat, { "emoji": sb.emoji, "reactions": reaction.count, "jump": `https://discord.com/channels/${guildID}/${channelID}/${messageID}` }) })
				const result = await snow.channel.createMessage(sb.channel_id, { flags: MessageFlags.IsComponentsV2, components, allowed_mentions: { parse: [] } })
				await db.all("INSERT INTO starboard_map (message_id, sb_message_id) VALUES (?, ?)", [message.id, result.id]).catch(() => void 0)
			}
		}
	} finally {
		if (!existingPost) deferedChanges.delete(messageID)
	}

	if (existingPost) {
		const post = existingPost
		setTimeout(() => {
			const reactionUpToDate = message.reactions?.find(r => r.emoji.name === sb.emoji)
			if (reactionUpToDate) {
				components.unshift({ type: ComponentType.TextDisplay, content: utils.replace(starboardContentFormat, { "emoji": sb.emoji, "reactions": reactionUpToDate.count, "jump": `https://discord.com/channels/${guildID}/${channelID}/${messageID}` }) })
				snow.channel.editMessage(sb.channel_id, post.sb_message_id, { content: null, embeds: [], flags: MessageFlags.IsComponentsV2, components, allowed_mentions: { parse: [] } }).catch(() => void 0)
			}
			deferedChanges.delete(messageID)
		}, 5000)
	}
}

/**
 * @typedef {{ guild_id: string, channel_id: string, ignore_channel_ids: string | null, emoji: string, min: number, instant_promote_role_ids: string | null }} DBStarboards
 */

/**
 * @typedef {{ message_id: string, sb_message_id: string }} DBStarboardMap
 */
