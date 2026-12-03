import { Agent } from '../model/agent.js';
import { Message } from "../model/message.js";
import { Conversation } from "../model/conversation.js";
import { llmModelClient, llmInfo, preprocessCorpus, llmEmbeddingModel } from "../connection/llm.js";
import { qdrant } from '../connection/qdrant.js';
import Env from '../util/Env.js';

import { Op } from 'sequelize';
import { ApiError } from '../contracts/Error.js';

class Controller {

	async chat(agent_id, user_id, conversation_id, user_text, channel_id, external_user_id, external_user_name) {

		// Só o dono do agente pode conversar com ele; agente alheio é tratado como inexistente.
		const agent = await Agent.findOne({
			where: { id: agent_id, user_id }
		});

		if (!agent) throw ApiError.notFound('Agente não encontrado.');

		// Agente arquivado não atende: mesmo formato de erro dos demais, mas 503.
		if (agent.status === 'archived') throw ApiError.unavailable('Serviço atualmente desativado.');

		const conversation = conversation_id
		? await Conversation.findOne({ where: { id: conversation_id, agent_id: agent.id } })
		: await Conversation.create(
			{ 
				agent_id: agent.id,
				user_id: user_id,
				channel_id: channel_id || 1,
				external_user_id: external_user_id || null,
				external_user_name: external_user_name || null
			}
		);

		if (!conversation) throw ApiError.notFound('Conversa não encontrada.');

		// Conversa fechada não recebe mais mensagens — mesmo erro do agente arquivado.
		if (conversation.status === 'closed') throw ApiError.unavailable('Serviço atualmente desativado.');

		const history = await Message.findAll({
			where: { conversation_id: conversation.id },
			order: [['id', 'DESC']],
			limit: 20
		});

		await Message.create(
			{ 
				conversation_id: conversation.id,
				role: 'user',
				content: user_text
			}
		);
		
		//configura o objetivo e descrição para o agente...
		const systemPrompt = [agent.objective, agent.description].filter(Boolean).join('\n\n');

		const modelConfig = typeof agent.model_config === 'string' ? JSON.parse(agent.model_config) : (agent.model_config || {});

		const modelOptions = modelConfig.options || {};

		//procura de chunk mais proximo para contexto com documentos...
		let knowledge_chunks = null;

		//embedar o prompt do usuario
		const embed = await llmEmbeddingModel.embedText(user_text);

		const qdrantSearch = await qdrant.query(Env.getQdrantCollection(), {
			query: embed,
			limit: 10,
			with_payload: true,
			with_vector: false,
			filter:{
				must:{
					key: 'agent_id',
					match: {
						value: agent.id
					}
				}
			}
		});

		const chunks = (qdrantSearch?.points || []).map((p) => p?.payload?.text ).filter(Boolean);

		if (chunks.length > 0) {
			knowledge_chunks = chunks.map((c, i) => ({ index: i, text: c }));
		}

		const contextText = (knowledge_chunks || []).map((k) => k.text).join('');

		const ragSystem = contextText ? contextText : '';

		const chat = await llmModelClient.chat([
			{ role: 'system', content: `SEU OBJETIVO E DESCRIÇÃO: (${preprocessCorpus(systemPrompt)}) CONTEXTO: (${ragSystem})` },
			...history.map(m => ({ role: m.role, content: preprocessCorpus(m.content) })),
			{ role: 'user', content: preprocessCorpus(user_text) }
		], modelOptions);

		await Message.create({ 
			conversation_id: conversation.id,
			role: 'assistant', 
			content: chat.content,
			knowledge_chunks: knowledge_chunks,
			tokens_used: chat.tokens_used,
			tool_calls: chat.tool_calls,
			latency_ms: chat.latency_ms
		});

		agent.status = 'active';
		agent.save();

		conversation.last_message_at = new Date();
		await conversation.save();

		return { 
			conversation_id: conversation.id, 
			reply: chat.content,
			rawResponse: chat.raw
		};

	}

	async create(user_id, channel_id, name, description, objective, agent_option_temp, agent_option_top_p, agent_option_num_predict) {

		const existingAgent = await Agent.findOne({ 
			where: {
				name: name,
				user_id: user_id
			} 
		});

        if (existingAgent) {
            throw ApiError.validation('Nome de agente já utilizado, use outro nome.', 409);
        }

		const agentModelConfig = {
			provider: llmInfo.provider,
			model: llmInfo.model,
			options: {
				temperature: agent_option_temp || 0.7,
				top_p: agent_option_top_p || 0.9,
				num_predict: agent_option_num_predict || 300
			},
			used_at: new Date()
		}

		return await Agent.create(
			{ 
				user_id: user_id,
				channel_id: channel_id,
				name: name,
				status: 'active',
				description: description, 
				objective: objective, 
				model_config: agentModelConfig
			}
		);

	}

	async findAll(page = 1, size = 10, search = '', user_id = null) {
		page = Math.max(1, parseInt(page, 10) || 1);
		size = Math.max(1, parseInt(size, 10) || 10);
		search = typeof search === 'string' ? search.trim() : '';

		const where = {};
		if (user_id !== null && user_id !== undefined) where.user_id = user_id;
		if (search) {
			where[Op.or] = [
				{ name: { [Op.like]: `%${search}%` } },
				{ description: { [Op.like]: `%${search}%` } },
				{ objective: { [Op.like]: `%${search}%` } }
			];
		}
		const { rows, count: total } = await Agent.findAndCountAll({
			where,
			offset: (page - 1) * size,
			limit: size,
			order: [['created_at', 'DESC']]
		});

		return {
			data: rows,
			total,
			quantity: rows.length,
			totalPages: Math.ceil(total / size)
		};
	}

	async getAllConversations(id, user_id, page = 1, size = 10) {
		page = Math.max(1, parseInt(page, 10) || 1);
		size = Math.max(1, parseInt(size, 10) || 10);

		// Só o dono do agente pode listar suas conversas; agente alheio é tratado como inexistente.
		const agent = await Agent.findOne({ where: { id, user_id } });
		if (!agent) throw ApiError.notFound('Agente não encontrado.');

		const { rows, count: total } = await Conversation.findAndCountAll({
			where: { agent_id: id },
			offset: (page - 1) * size,
			limit: size,
			order: [['created_at', 'DESC']]
		});

		return {
			data: rows,
			total,
			quantity: rows.length,
			totalPages: Math.ceil(total / size)
		};
	}

	async find(id, user_id) {
		const record = await Agent.findOne({ where: { id, user_id } });
		if (!record) {
			throw ApiError.notFound('Agente não encontrado.');
		}
		return record;
	}

	async update(id, user_id, channel_id, name, description, objective, agent_option_temp, agent_option_top_p, agent_option_num_predict) {
		// user_id serve apenas para filtrar o dono; nunca é reatribuído (impede transferência de posse).
		const record = await Agent.findOne({ where: { id, user_id } });

		if (!record) {
			throw ApiError.notFound('Agente não encontrado.');
		}

		if (channel_id !== undefined) record.channel_id = channel_id;
		if (name !== undefined) record.name = name;
		if (description !== undefined) record.description = description;
		if (objective !== undefined) record.objective = objective;

		const currentModelConfig = typeof record.model_config === 'string' ? JSON.parse(record.model_config) : (record.model_config || {});

		const modelConfig = {
			...currentModelConfig,
			provider: currentModelConfig.provider || llmInfo.provider,
			model: currentModelConfig.model || llmInfo.model,
			options: {
				...(currentModelConfig.options || {}),
			},
			used_at: currentModelConfig.used_at || new Date()
		};

		if (agent_option_temp !== undefined) modelConfig.options.temperature = agent_option_temp;
		if (agent_option_top_p !== undefined) modelConfig.options.top_p = agent_option_top_p;
		if (agent_option_num_predict !== undefined) modelConfig.options.num_predict = agent_option_num_predict;

		record.model_config = modelConfig;

		await record.save();

		return record;
	}

	async toggleStatus(id, user_id, status) {
		const record = await Agent.findOne({ where: { id, user_id } });

		if (!record) {
			throw ApiError.notFound('Agente não encontrado.');
		}

		if (!['draft', 'active', 'archived'].includes(status)) {
			throw ApiError.validation("Status must be 'draft', 'active' or 'archived'.");
		}

		record.status = status;
		await record.save();

		return record;
	}

	async delete(id, user_id) {
		const record = await Agent.findOne({ where: { id, user_id } });
		
		if (!record) {
			throw ApiError.notFound('Agente não encontrado.');
		}

		await record.destroy();

		return { message: 'Agente deletado com sucesso.' };
	}

}

const AgentController = new Controller();
export { AgentController };