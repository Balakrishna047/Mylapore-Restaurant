/**
 * @description Invocable Apex Action for the Agentforce "Browse Menu" action.
 * Calls the Mylapore Express Agent Gateway (POST /api/v1/agent/menu/search) through the Named Credential
 * "Mylapore_Express_API". The External Credential adds the gateway API key; nothing secret lives here.
 *
 * The backend decides: dish names, prices, tags and counts all come from the API response. This class
 * never invents a count or a descriptive claim about the food.
 */
public with sharing class MylaporeBrowseMenuAction {

    private static final Integer MAX_RESULTS = 8;

    public class MenuRequest {
        @InvocableVariable(label='Category' description='Dish category name, e.g. Curries, Tiffin, Rice, Sweets' required=false)
        public String category;

        @InvocableVariable(label='Dietary Preference' description='VEGAN, JAIN or GLUTEN_FREE' required=false)
        public String dietaryPreference;

        @InvocableVariable(label='Search Query' description='Keyword search for dishes' required=false)
        public String searchQuery;
    }

    public class MenuResponse {
        @InvocableVariable(label='Menu JSON Result' description='JSON array of matching dishes exactly as returned by the API')
        public String menuJson;

        @InvocableVariable(label='Dish Count' description='Number of dishes returned by the API')
        public Integer dishCount;

        @InvocableVariable(label='Summary' description='Plain statement of what was found; never describe dishes beyond menuJson')
        public String summary;
    }

    @InvocableMethod(label='Browse Mylapore Menu' description='Looks up dishes and prices from the Mylapore Express catalog. Only report what is in the returned data.')
    public static List<MenuResponse> browseMenu(List<MenuRequest> requests) {
        List<MenuResponse> responses = new List<MenuResponse>();

        for (MenuRequest req : requests) {
            MenuResponse res = new MenuResponse();
            res.menuJson = '[]';
            res.dishCount = 0;
            try {
                // The gateway searches by free text; a category name is folded into the query.
                List<String> terms = new List<String>();
                if (String.isNotBlank(req.category)) terms.add(req.category.trim());
                if (String.isNotBlank(req.searchQuery)) terms.add(req.searchQuery.trim());

                Map<String, Object> body = new Map<String, Object>();
                body.put('query', String.join(terms, ' '));
                body.put('limit', MAX_RESULTS);
                if (String.isNotBlank(req.dietaryPreference)) {
                    body.put('dietaryTags', new List<String>{ req.dietaryPreference.trim().toUpperCase().replace('-', '_') });
                }

                HttpRequest httpReq = new HttpRequest();
                httpReq.setEndpoint('callout:Mylapore_Express_API/api/v1/agent/menu/search');
                httpReq.setMethod('POST');
                httpReq.setHeader('Content-Type', 'application/json');
                httpReq.setHeader('Accept', 'application/json');
                httpReq.setBody(JSON.serialize(body));
                httpReq.setTimeout(10000);

                HttpResponse httpRes = new Http().send(httpReq);

                if (httpRes.getStatusCode() == 200 || httpRes.getStatusCode() == 201) {
                    Map<String, Object> parsed = (Map<String, Object>) JSON.deserializeUntyped(httpRes.getBody());
                    List<Object> items = parsed.get('items') instanceof List<Object>
                        ? (List<Object>) parsed.get('items')
                        : new List<Object>();
                    res.menuJson = JSON.serialize(items);
                    res.dishCount = items.size();
                    res.summary = items.isEmpty()
                        ? 'No dishes matched that search.'
                        : 'Found ' + items.size() + ' matching dish(es). Use only the names, prices and details in the returned data.';
                } else {
                    res.summary = 'The menu service could not be reached right now (status ' + httpRes.getStatusCode() + '). Do not guess menu details.';
                }
            } catch (Exception ex) {
                res.summary = 'The menu service could not be reached right now. Do not guess menu details.';
                System.debug(LoggingLevel.ERROR, 'MylaporeBrowseMenuAction failed: ' + ex.getMessage());
            }
            responses.add(res);
        }

        return responses;
    }
}
