import express from "express";
import { body, query, validationResult } from "express-validator";
import { randomUUID } from "crypto";
import { isAuth } from "../middleware/auth.js";
import { Integration } from "../model/integration.js";
import { exchangeBusinessToken, fetchPhoneNumber, fetchWaba, subscribeApp, registerPhoneNumber, createMessageTemplateTest, getTemplateMessageData, graph } from "../connection/meta.js";
import { sendTemplateMessage } from "../service/whatsapp/client.js";
import Env from "../util/Env.js";
import Util from "../util/Util.js";
import { Channel } from "../model/channel.js";

const WhatsappRouter = express.Router();

/** Monta a `Error` com `status` e `code` que o `errorHandler` devolve ao SPA. */
function fail(message, status, code) {
    const error = new Error(message);
    error.status = status;
    error.code = code;
    return error;
}

/**
 * POST /v1/whatsapp/connect
 * -----------------------------------------------------------------------------
 * Prepara a conexão antes do popup: cria (ou reutiliza) a linha `integration`
 * do usuário em `processing` e devolve um `connect_code` de uso único. O SPA
 * guarda esse código e o envia de volta no `/callback` junto com o `code` da
 * Meta — é o que prova que o popup foi aberto por esta sessão.
 *
 */
WhatsappRouter.post('/connect', isAuth, async (req, res, next) => {
    try {
        const user_id = req.auth.data.sub;
        const connect_code = randomUUID();

        let integration = await Integration.findOne({
            where: { user_id: user_id, provider: 'whatsapp' },
            order: [['created_at', 'DESC']]
        });

        let whatsappChannel = await Channel.findOne({
            where: { type: 'whatsapp' }
        })

        if (integration) {
            integration.status = 'processing';
            integration.icon_url = "/public/images/whatsapp-logo.png";
            integration.credentials = null;
            integration.channel_id = whatsappChannel.id
            integration.metadata = { ...(integration.metadata || {}), connect_code };
            await integration.save();
        } else {
            integration = await Integration.create({
                user_id: user_id,
                icon_url: "/public/images/whatsapp-logo.png",
                credentials: null,
                channel_id: whatsappChannel.id,
                provider: 'whatsapp',
                label: 'WhatsApp',
                auth_type: 'oauth2',
                status: 'processing',
                metadata: { connect_code }
            });
        }

        res.status(200).json({ connect_code });
    } catch (err) { next(err); }
});

WhatsappRouter.post('/callback', [
    body('connect_code').notEmpty().withMessage('O código de conexão é obrigatório.').isString().withMessage('O código de conexão deve ser uma string.'),
    body('code').notEmpty().withMessage('O código de autorização é obrigatório.').isString().withMessage('O código de autorização deve ser uma string.'),
    body('waba_id').notEmpty().withMessage('O ID da conta WhatsApp é obrigatório.').isString().withMessage('O ID da conta WhatsApp deve ser uma string.'),
    body('phone_number_id').notEmpty().withMessage('O ID do número é obrigatório.').isString().withMessage('O ID do número deve ser uma string.'),
], isAuth, async (req, res, next) => {
    try {
        const validation = validationResult(req);
        if (!validation.isEmpty()) return res.status(400).send({ missing: validation.array() });

        const user_id = req.auth.data.sub;

        const integration = await Integration.findOne({
            where: { user_id, provider: 'whatsapp' },
            order: [['created_at', 'DESC']]
        });

        if (!integration || integration.metadata?.connect_code !== req.body.connect_code) {
            throw fail('Conexão não iniciada ou expirada. Feche e abra novamente.', 403, 'WHATSAPP_CONNECT_CODE_INVALID');
        }

        // A troca exige o App Secret e o TTL do code é de 30 segundos: na hora.
        const business_token = await exchangeBusinessToken(req.body.code);

        // Os IDs vêm do popup; só valem se o token novo conseguir lê-los.
        const waba = await fetchWaba(req.body.waba_id, business_token);
        const phone = await fetchPhoneNumber(req.body.phone_number_id, business_token);

        console.log("business_token")
        console.log(business_token);

        console.log("waba")
        console.log(waba);

        console.log("phone")
        console.log(phone);

        const { connect_code, ...metadata } = integration.metadata || {};

        integration.status = 'active';
        integration.label = `${phone.display_phone_number}`;
        integration.credentials = JSON.stringify({
            business_token,
            app_id: Env.getMetaAppId(),
            graph_version: Env.getMetaGraphVersion()
        });

        console.log("subscribe app")
        const metaSubscribedApp = await subscribeApp(waba.id, business_token);
        console.log(metaSubscribedApp);

        console.log("register number in cloud api")
        let pinCode = null;

        // Só registra na Cloud API se o número ainda não estiver conectado
        if (phone.status !== 'CONNECTED') {
            pinCode = Util.generateCode(6);
            try {
                const registerCloudNumber = await registerPhoneNumber(phone.id, business_token, pinCode);
                console.log(registerCloudNumber);
            } catch (regErr) {
                // Se bater no rate limit de 72h (#133016) durante testes, não trava o onboarding
                if (regErr?.message?.includes('133016') || regErr?.stack?.includes('133016')) {
                    console.warn("Rate limit #133016 atingido, prosseguindo sem novo registro.");
                    pinCode = null;
                } else {
                    throw regErr;
                }
            }
        } else {
            console.log("Número já está CONNECTED na Cloud API, pulando /register.");
            pinCode = metadata?.pin_registered_phone_code ?? null;
        }

        console.log("create a test template")
        const createTestTemplateMessage = await createMessageTemplateTest(waba.id, business_token);
        console.log(createTestTemplateMessage);

        integration.metadata = {
            ...metadata,
            waba_id: req.body.waba_id,
            phone_number_id: req.body.phone_number_id,
            display_phone_number: phone.display_phone_number ?? null,
            verified_name: phone.verified_name ?? null,
            quality_rating: phone.quality_rating ?? null,
            waba_name: waba.name ?? null,
            pin_registered_phone_code: pinCode,
            test_template_id: createTestTemplateMessage.id,
            connected_at: new Date().toISOString()
        };

        await integration.save();

        res.status(200).json({
            waba_id: req.body.waba_id,
            phone_number_id: req.body.phone_number_id,
            display_phone_number: phone.display_phone_number ?? null
        });
    } catch (err) { next(err); }
});

WhatsappRouter.get('/webhook', [
    query('hub.mode').optional().isString().withMessage('O modo do hub deve ser um texto.'),
    query('hub.verify_token').optional().isString().withMessage('O token de verificação do hub deve ser um texto.'),
    query('hub.challenge').optional().isString().withMessage('O desafio do hub deve ser um texto.'),
], (req, res) => {
    const validation = validationResult(req);
    if (!validation.isEmpty()) return res.status(400).send({ missing: validation.array() });

    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (!Env.getWabaVerifyToken()) {
        return res.status(500).json({ error: 'Verify token não configurado no servidor.' });
    }

    if (mode === 'subscribe' && token === Env.getWabaVerifyToken()) {
        return res.status(200).type('text/plain').send(String(challenge ?? ''));
    }

    return res.status(403).json({ error: 'Falha na verificação do webhook.' });
});

WhatsappRouter.post('/send-test-template', [
    body('phone_number_id').notEmpty().withMessage('O ID do número é obrigatório.').isString().withMessage('O ID do número deve ser uma string.'),
    body('to').notEmpty().withMessage('O número de destino é obrigatório.').isString().withMessage('O número de destino deve ser uma string.'),
    body('language_code').optional().isString().withMessage('O código do idioma deve ser uma string.'),
], isAuth, async (req, res, next) => {
    try {
        const validation = validationResult(req);
        if (!validation.isEmpty()) return res.status(400).send({ missing: validation.array() });

        const user_id = req.auth.data.sub;

        const integration = await Integration.findOne({
            where: { user_id, provider: 'whatsapp' },
            order: [['created_at', 'DESC']]
        });

        if (!integration || integration.status !== 'active') {
            throw fail('Integração WhatsApp não encontrada ou inativa.', 404, 'WHATSAPP_INTEGRATION_NOT_FOUND');
        }

        const credentials = JSON.parse(integration.credentials || '{}');
        const accessToken = credentials.business_token;
        const phoneNumberId = req.body.phone_number_id || integration.metadata?.phone_number_id;

        if (!phoneNumberId) {
            throw fail('Phone Number ID não encontrado.', 400, 'WHATSAPP_PHONE_NUMBER_ID_MISSING');
        }

        if (!accessToken) {
            throw fail('Token de acesso não encontrado na integração.', 400, 'WHATSAPP_TOKEN_MISSING');
        }

        const result = await sendTemplateMessage(
            phoneNumberId,
            accessToken,
            req.body.to,
            "confirmacao_atendimento_ativo",
            req.body.language_code || 'pt_BR'
        );

        res.status(200).json({ success: true, message_id: result.messages?.[0]?.id, data: result });
    } catch (err) { next(err); }
});

WhatsappRouter.get('/test-template', isAuth, async (req, res, next) => {
    try {
        const user_id = req.auth.data.sub;

        const integration = await Integration.findOne({
            where: { user_id, provider: 'whatsapp' },
            order: [['created_at', 'DESC']]
        });

        if (!integration || integration.status !== 'active') {
            throw fail('Integração WhatsApp não encontrada ou inativa.', 404, 'WHATSAPP_INTEGRATION_NOT_FOUND');
        }

        const credentials = JSON.parse(integration.credentials || '{}');
        const accessToken = credentials.business_token;
        const wabaId = integration.metadata?.waba_id;

        if (!accessToken) {
            throw fail('Token de acesso não encontrado na integração.', 400, 'WHATSAPP_TOKEN_MISSING');
        }

        if (!wabaId) {
            throw fail('WABA ID não encontrado na integração.', 400, 'WHATSAPP_WABA_ID_MISSING');
        }

        // Busca todos os templates da WABA e filtra pelo nome "confirmacao_atendimento_ativo"
        const templates = await graph(`/${wabaId}/message_templates`, {
            token: accessToken,
            query: { fields: 'id,name,status,language,category,components' }
        });

        const testTemplate = templates?.data?.find(t => t.name === 'confirmacao_atendimento_ativo');

        if (!testTemplate) {
            return res.status(200).json({ 
                success: true, 
                data: { 
                    exists: false, 
                    status: 'NOT_FOUND',
                    message: 'Template de teste não encontrado' 
                } 
            });
        }

        res.status(200).json({ 
            success: true, 
            data: { 
                exists: true, 
                status: testTemplate.status,
                id: testTemplate.id,
                name: testTemplate.name,
                language: testTemplate.language,
                category: testTemplate.category
            } 
        });
    } catch (err) { next(err); }
});

export { WhatsappRouter };
