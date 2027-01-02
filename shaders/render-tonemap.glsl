// Combine the image with the bloom, apply the exposure, and convert to display colors

in vec2 vTexCoord;
layout(location = 0) out vec4 color_out;

uniform sampler2D image_sampler;
uniform sampler2D bloom_sampler;
uniform sampler2D exposure_sampler;
uniform float uBloom;
uniform bool  uAutoExposure;
uniform bool  uFilmic;
uniform float uExposure;     // in stops
uniform float uInvGamma;
uniform float uSaturation;
uniform float uContrast;
uniform bool  uTransparent;  // is there no background? (then the result has an alpha channel)

// The AgX transform by Troy Sobotka, in the polynomial form fitted by Benjamin Wrensch (MIT license).
// Intensely bright colors such as those of fire gracefully approach white, rather than turning into flat saturated patches.
vec3 agx(in vec3 c)
{
    const mat3 inset = mat3(0.842479062253094,  0.0423282422610123, 0.0423756549057051,
                            0.0784335999999992, 0.878468636469772,  0.0784336,
                            0.0792237451477643, 0.0791661274605434, 0.879142973793104);
    c = log2(max(inset*c, vec3(1.0e-10)));
    c = clamp((c + 12.47393)/(4.026069 + 12.47393), 0.0, 1.0);
    vec3 c2 = c*c;
    vec3 c4 = c2*c2;
    return 15.5*c4*c2 - 40.14*c4*c + 31.96*c4 - 6.868*c2*c + 0.4298*c2 + 0.1191*c - 0.00232;
}

vec3 agxOutset(in vec3 c)
{
    const mat3 outset = mat3( 1.19687900512017,   -0.0528968517574562, -0.0529716355144438,
                             -0.0980208811401368,  1.15190312990417,   -0.0980434501171241,
                             -0.0990297440797205, -0.0989611768448433,  1.15107367264116);
    return outset*c;
}

void main()
{
    vec4 image = texture(image_sampler, vTexCoord);
    vec3 c = image.rgb;
    if (uBloom > 0.0) c = mix(c, texture(bloom_sampler, vTexCoord).rgb, uBloom);

    if (uFilmic)
    {
        float exposure = uExposure;
        if (uAutoExposure) exposure += log2(0.18) - texelFetch(exposure_sampler, ivec2(0), 0).x/log(2.0);
        c = agx(c*exp2(exposure));
        c = pow(max(c, vec3(0.0)), vec3(uContrast));
        float Y = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = agxOutset(Y + uSaturation*(c - Y));
    }
    else
    {
        c = exp2(uExposure)*pow(c, vec3(uInvGamma));
        c = c/(1.0 + c);
        float mean = (c.r + c.g + c.b)/3.0;
        vec3 d = c - mean;
        c = mean + sign(d)*pow(abs(d), vec3(1.0/uSaturation));
    }

    // Light which the volume gives out also has to cover the background somewhat, or it would be lost
    if (uTransparent)
    {
        c = clamp(c, 0.0, 1.0);
        float alpha = clamp(max(image.a, max(c.r, max(c.g, c.b))), 0.0, 1.0);
        color_out = vec4(c/max(alpha, 1.0e-3), alpha);
        return;
    }

    // Dither, to hide the steps between display levels in smooth gradients
    float noise = fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    color_out = vec4(c + (noise - 0.5)/255.0, 1.0);
}
